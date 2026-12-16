import { createHash, createSign } from "node:crypto";
import { TIME_ZONE } from "./dates.js";

const DEFAULT_API_URL = "https://www.googleapis.com/calendar/v3";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";

export type CalendarEvent =
  | { uid: string; title: string; description?: string; kind: "allDay"; date: string }
  | { uid: string; title: string; description?: string; kind: "timed"; start: Date; end: Date };

export class CalendarConfigError extends Error {}

type ServiceAccount = { client_email: string; private_key: string; token_uri: string };

function readConfig(): { account: ServiceAccount; calendarId: string; apiUrl: string } {
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  const calendarId = process.env.GOOGLE_CALENDAR_ID?.trim();
  const missing = [!rawKey && "GOOGLE_SERVICE_ACCOUNT_JSON", !calendarId && "GOOGLE_CALENDAR_ID"].filter(Boolean);
  if (missing.length > 0) throw new CalendarConfigError(`Missing secrets: ${missing.join(", ")}`);

  let parsed: Partial<ServiceAccount>;
  try {
    parsed = JSON.parse(rawKey!);
  } catch {
    throw new CalendarConfigError("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the whole key file.");
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new CalendarConfigError("GOOGLE_SERVICE_ACCOUNT_JSON has no client_email or private_key.");
  }
  return {
    account: {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
      token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
    },
    calendarId: calendarId!,
    apiUrl: process.env.GCAL_API_URL?.trim() || DEFAULT_API_URL,
  };
}

const base64url = (input: string | Buffer) => Buffer.from(input).toString("base64url");

async function fetchAccessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: account.token_uri, iat: now, exp: now + 3600 }),
  );
  let signature: string;
  try {
    signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(account.private_key, "base64url");
  } catch {
    throw new CalendarConfigError("The private_key in GOOGLE_SERVICE_ACCOUNT_JSON is not a valid key.");
  }
  const response = await fetch(account.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!response.ok || !body.access_token) {
    throw new CalendarConfigError(
      `Google rejected the service account key (HTTP ${response.status}${body.error_description ? `: ${body.error_description}` : ""}).`,
    );
  }
  return body.access_token;
}

/** Google event ids allow only base32hex characters; hex is a subset. */
function eventId(uid: string): string {
  return createHash("sha1").update(uid).digest("hex");
}

function nextDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function toResource(event: CalendarEvent) {
  const times =
    event.kind === "allDay"
      ? { start: { date: event.date }, end: { date: nextDay(event.date) }, transparency: "transparent" }
      : {
          start: { dateTime: event.start.toISOString(), timeZone: TIME_ZONE },
          end: { dateTime: event.end.toISOString(), timeZone: TIME_ZONE },
        };
  return {
    id: eventId(event.uid),
    summary: event.title,
    description: event.description ?? "",
    status: "confirmed",
    ...times,
  };
}

export type CalendarClient = {
  calendar: { name: string };
  put(event: CalendarEvent): Promise<void>;
};

export async function openCalendar(): Promise<CalendarClient> {
  const { account, calendarId, apiUrl } = readConfig();
  const token = await fetchAccessToken(account);
  const eventsUrl = `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events`;

  const call = async (method: string, url: string, resource: object) => {
    const response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(resource),
    });
    return { status: response.status, text: await response.text() };
  };

  return {
    calendar: { name: calendarId },
    async put(event) {
      const resource = toResource(event);
      // Insert with a fixed id; an existing (or previously deleted) event with that id is updated instead.
      let res = await call("POST", eventsUrl, resource);
      if (res.status === 409) res = await call("PUT", `${eventsUrl}/${resource.id}`, resource);
      if (res.status === 404 || res.status === 403) {
        throw new CalendarConfigError(
          `Google Calendar "${calendarId}" is not shared with ${account.client_email} ` +
            `with "Make changes to events" permission (HTTP ${res.status}).`,
        );
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Google Calendar write failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
      }
    },
  };
}
