import { createHash } from "node:crypto";
import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { CalendarConfigError, openCalendar } from "../lib/caldav.js";
import {
  FRIDAY,
  HEBREW_MONTHS,
  daysInMonth,
  isoDate,
  israelTimeToUtc,
  parseWeekday,
  todayInIsrael,
  weekdayOf,
} from "../lib/dates.js";
import { buildIcs, type CalendarEvent } from "../lib/ics.js";

const FRIDAY_START_HOUR = 8;
const FRIDAY_END_HOUR = 13;

function shiftUid(date: string, station: string): string {
  const stationHash = createHash("sha1").update(station).digest("hex").slice(0, 8);
  return `ben-amir-shift-${date}-${stationHash}@ben-amir-shifts`;
}

export default defineTool({
  description: prompt`
    Write Ben Amir's shifts for one month to the family iCloud calendar.
    Pass ALL of his shifts for the month in one call (an empty list is allowed).
    Each shift: day number, weekday label as printed in the table, and the station
    (column header, e.g. "פגיה", "יילודים", "מיון ב").
    Friday shifts become 08:00-13:00 events; other days become all-day events.
    Also writes a summary event for today. Safe to repeat: re-sending the same
    month replaces the earlier events for that month.
  `,
  inputSchema: z.object({
    year: z.number().int().min(2024).max(2100),
    month: z.number().int().min(1).max(12),
    shifts: z.array(
      z.object({
        day: z.number().int().min(1).max(31),
        weekday: z.string().min(1),
        station: z.string().min(1),
      }),
    ),
  }),
  effect: "idempotent",
  dryRunResult: ({ year, month, shifts }) => ({ ok: true, dryRun: true, year, month, count: shifts.length }),
  async execute({ year, month, shifts }, ctx) {
    const problems: string[] = [];
    for (const s of shifts) {
      const weekday = parseWeekday(s.weekday);
      if (s.day > daysInMonth(year, month)) {
        problems.push(`day ${s.day} does not exist in ${month}/${year}`);
      } else if (weekday === undefined) {
        problems.push(`day ${s.day}: unknown weekday label "${s.weekday}"`);
      } else if (weekdayOf(year, month, s.day) !== weekday) {
        problems.push(`day ${s.day} is not "${s.weekday}" in ${month}/${year}`);
      }
    }
    if (problems.length > 0) {
      return { ok: false, written: 0, error: `Nothing was written. ${problems.join("; ")}` };
    }

    const events: CalendarEvent[] = shifts.map(s => {
      const date = isoDate(year, month, s.day);
      const station = s.station.trim();
      const title = `תורנות ${station} 🥳`;
      const uid = shiftUid(date, station);
      if (weekdayOf(year, month, s.day) === FRIDAY) {
        return {
          uid,
          title,
          kind: "timed",
          start: israelTimeToUtc(year, month, s.day, FRIDAY_START_HOUR),
          end: israelTimeToUtc(year, month, s.day, FRIDAY_END_HOUR),
        };
      }
      return { uid, title, kind: "allDay", date };
    });

    const monthLabel = `${HEBREW_MONTHS[month - 1]} ${year}`;
    const today = todayInIsrael();
    const summaryTitle =
      shifts.length > 0
        ? `סוכן התורנויות: נוספו ${shifts.length} תורנויות ל${monthLabel}`
        : `סוכן התורנויות: לא נמצאו תורנויות של בן אמיר ב${monthLabel}`;
    const summaryLines = shifts.map(s => `${s.day}/${month} (${s.weekday}) - ${s.station.trim()}`);
    events.push({
      uid: `ben-amir-summary-${year}-${String(month).padStart(2, "0")}@ben-amir-shifts`,
      title: summaryTitle,
      description: summaryLines.join("\n"),
      kind: "allDay",
      date: isoDate(today.year, today.month, today.day),
    });

    let client;
    try {
      client = await openCalendar(ctx.host.kv);
    } catch (error) {
      if (error instanceof CalendarConfigError) return { ok: false, written: 0, error: error.message };
      throw error;
    }

    const written: string[] = [];
    for (const event of events) {
      written.push(await client.put(event.uid, buildIcs(event)));
    }

    // A corrected schedule for the same month must not leave old shifts behind.
    const monthKey = `month:${year}-${String(month).padStart(2, "0")}`;
    const previous = ((await ctx.host.kv.get(monthKey)) as string[] | undefined) ?? [];
    const stale = previous.filter(href => !written.includes(href));
    for (const href of stale) await client.remove(href);
    await ctx.host.kv.put(monthKey, written);

    return {
      ok: true,
      calendar: client.calendar.name,
      month: monthLabel,
      shiftsWritten: shifts.length,
      removedStale: stale.length,
      events: events.map(e =>
        e.kind === "allDay"
          ? { title: e.title, date: e.date, allDay: true }
          : { title: e.title, start: e.start.toISOString(), end: e.end.toISOString(), allDay: false },
      ),
    };
  },
});
