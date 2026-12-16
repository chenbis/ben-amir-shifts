import { createHash } from "node:crypto";
import type { HostKvApi } from "@grok/agent-sdk";
import { TIME_ZONE } from "./dates.js";
import { CalendarConfigError, getAccessToken } from "./google-auth.js";

export { CalendarConfigError } from "./google-auth.js";

const DEFAULT_API_URL = "https://www.googleapis.com/calendar/v3";

type EventBase = { uid: string; title: string; description?: string; popupAtStart?: boolean };

export type CalendarEvent =
  | (EventBase & { kind: "allDay"; date: string })
  | (EventBase & { kind: "timed"; start: Date; end: Date });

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
    ...(event.popupAtStart
      ? { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] } }
      : {}),
  };
}

export type CalendarClient = {
  calendar: { name: string };
  put(event: CalendarEvent): Promise<void>;
  /** Removes an event the agent itself created (never used for shifts). Missing events are ignored. */
  remove(uid: string): Promise<void>;
};

export async function openCalendar(kv: HostKvApi): Promise<CalendarClient> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID?.trim() || "primary";
  const apiUrl = process.env.GCAL_API_URL?.trim() || DEFAULT_API_URL;
  const token = await getAccessToken(kv);
  const eventsUrl = `${apiUrl}/calendars/${encodeURIComponent(calendarId)}/events`;

  const call = async (method: string, url: string, resource?: object) => {
    const response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: resource ? JSON.stringify(resource) : undefined,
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
          `Google Calendar "${calendarId}" was not found, or the signed-in account cannot add events to it (HTTP ${res.status}).`,
        );
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Google Calendar write failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
      }
    },
    async remove(uid) {
      const res = await call("DELETE", `${eventsUrl}/${eventId(uid)}`);
      if (res.status === 404 || res.status === 410) return;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Google Calendar delete failed: HTTP ${res.status} ${res.text.slice(0, 300)}`);
      }
    },
  };
}
