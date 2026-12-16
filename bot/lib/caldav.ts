import type { HostKvApi } from "@grok/agent-sdk";

const DEFAULT_CALDAV_URL = "https://caldav.icloud.com/";
const CALENDAR_CACHE_KEY = "caldav:calendar";

type Credentials = { baseUrl: string; user: string; password: string; calendarName: string };

export type Calendar = { url: string; name: string };

export class CalendarConfigError extends Error {}

function readCredentials(): Credentials {
  const user = process.env.ICLOUD_APPLE_ID?.trim();
  const password = process.env.ICLOUD_APP_PASSWORD?.trim();
  const calendarName = process.env.ICLOUD_CALENDAR_NAME?.trim();
  const missing = [
    !user && "ICLOUD_APPLE_ID",
    !password && "ICLOUD_APP_PASSWORD",
    !calendarName && "ICLOUD_CALENDAR_NAME",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new CalendarConfigError(`Missing secrets: ${missing.join(", ")}`);
  }
  return {
    baseUrl: process.env.CALDAV_URL?.trim() || DEFAULT_CALDAV_URL,
    user: user!,
    password: password!,
    calendarName: calendarName!,
  };
}

/**
 * One CalDAV request. Redirects are followed by hand because fetch drops
 * the Authorization header when iCloud redirects to its pXX-caldav hosts.
 */
async function dav(
  creds: Credentials,
  method: string,
  url: string,
  options: { body?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string; url: string }> {
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetch(target, {
      method,
      redirect: "manual",
      headers: {
        authorization: `Basic ${Buffer.from(`${creds.user}:${creds.password}`).toString("base64")}`,
        ...(options.body ? { "content-type": "application/xml; charset=utf-8" } : {}),
        ...options.headers,
      },
      body: options.body,
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      target = new URL(location, target).toString();
      continue;
    }
    if (response.status === 401) {
      throw new CalendarConfigError(
        "iCloud rejected the Apple ID or app-specific password (HTTP 401).",
      );
    }
    return { status: response.status, text: await response.text(), url: target };
  }
  throw new Error(`Too many redirects for ${method} ${url}`);
}

function tagPattern(tag: string): RegExp {
  return new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "gi");
}

function firstInner(xml: string, tag: string): string | undefined {
  return tagPattern(tag).exec(xml)?.[1];
}

function allInner(xml: string, tag: string): string[] {
  return [...xml.matchAll(tagPattern(tag))].map(m => m[1]);
}

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function hrefIn(xml: string | undefined, base: string): string | undefined {
  if (!xml) return undefined;
  const href = firstInner(xml, "href");
  return href ? new URL(decodeXml(href), base).toString() : undefined;
}

const PROPFIND = (props: string) =>
  `<?xml version="1.0" encoding="utf-8"?>` +
  `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${props}</d:prop></d:propfind>`;

async function discoverCalendar(creds: Credentials): Promise<Calendar> {
  const root = await dav(creds, "PROPFIND", creds.baseUrl, {
    body: PROPFIND("<d:current-user-principal/>"),
    headers: { depth: "0" },
  });
  const principal = hrefIn(firstInner(root.text, "current-user-principal"), root.url);
  if (!principal) throw new Error(`CalDAV: no current-user-principal (HTTP ${root.status})`);

  const principalRes = await dav(creds, "PROPFIND", principal, {
    body: PROPFIND("<c:calendar-home-set/>"),
    headers: { depth: "0" },
  });
  const home = hrefIn(firstInner(principalRes.text, "calendar-home-set"), principalRes.url);
  if (!home) throw new Error(`CalDAV: no calendar-home-set (HTTP ${principalRes.status})`);

  const homeRes = await dav(creds, "PROPFIND", home, {
    body: PROPFIND("<d:displayname/><d:resourcetype/>"),
    headers: { depth: "1" },
  });
  const calendars: Calendar[] = [];
  for (const block of allInner(homeRes.text, "response")) {
    const resourceType = firstInner(block, "resourcetype") ?? "";
    if (!/<(?:[\w-]+:)?calendar(?=[\s/>])/i.test(resourceType)) continue;
    const url = hrefIn(block, homeRes.url);
    const name = decodeXml(firstInner(block, "displayname") ?? "");
    if (url) calendars.push({ url: url.endsWith("/") ? url : `${url}/`, name });
  }
  const wanted = creds.calendarName.normalize("NFC");
  const match = calendars.find(c => c.name.normalize("NFC") === wanted);
  if (!match) {
    throw new CalendarConfigError(
      `No iCloud calendar named "${creds.calendarName}". Calendars found: ${
        calendars.map(c => `"${c.name}"`).join(", ") || "none"
      }`,
    );
  }
  return match;
}

export type CalendarClient = {
  calendar: Calendar;
  put(uid: string, ics: string): Promise<string>;
  remove(href: string): Promise<void>;
};

export async function openCalendar(kv: HostKvApi): Promise<CalendarClient> {
  const creds = readCredentials();
  const cacheTag = `${creds.baseUrl}|${creds.user}|${creds.calendarName}`;
  const cached = (await kv.get(CALENDAR_CACHE_KEY)) as { tag?: string; url?: string; name?: string } | undefined;
  let calendar: Calendar;
  if (cached?.tag === cacheTag && cached.url && cached.name !== undefined) {
    calendar = { url: cached.url, name: cached.name };
  } else {
    calendar = await discoverCalendar(creds);
    await kv.put(CALENDAR_CACHE_KEY, { tag: cacheTag, ...calendar });
  }

  return {
    calendar,
    async put(uid, ics) {
      const href = new URL(`${encodeURIComponent(uid)}.ics`, calendar.url).toString();
      const res = await dav(creds, "PUT", href, {
        body: ics,
        headers: { "content-type": "text/calendar; charset=utf-8" },
      });
      if (res.status === 404) {
        await kv.delete(CALENDAR_CACHE_KEY);
        throw new Error("Calendar URL is stale (HTTP 404). Try again.");
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`CalDAV PUT ${uid} failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
      }
      return href;
    },
    async remove(href) {
      const res = await dav(creds, "DELETE", href);
      if (res.status !== 404 && (res.status < 200 || res.status >= 300)) {
        throw new Error(`CalDAV DELETE failed: HTTP ${res.status}`);
      }
    },
  };
}
