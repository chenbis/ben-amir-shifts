import { createHash } from "node:crypto";
import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { CalendarConfigError, openCalendar, type CalendarEvent } from "../lib/gcal.js";
import {
  HEBREW_MONTHS,
  daysInMonth,
  isoDate,
  israelTimeToUtc,
  parseWeekday,
  todayInIsrael,
  weekdayOf,
} from "../lib/dates.js";

const MORNING_START_HOUR = 8;
const MORNING_END_HOUR = 13;
const MIN_SHIFTS_PER_MONTH = 5;
const MAX_SHIFTS_PER_MONTH = 7;
const ALERT_DELAY_MS = 60_000;
const ALERT_LENGTH_MS = 15 * 60_000;

type MonthRecord = { shifts: { date: string; weekday: string; station: string }[] };

/** Friday-morning shifts sit under a "בוקר" heading; the station name carries it (e.g. "בוקר קרדיאלים"). */
function isMorningShift(station: string): boolean {
  return station.includes("בוקר");
}

function shiftUid(date: string, station: string): string {
  const stationHash = createHash("sha1").update(station).digest("hex").slice(0, 8);
  return `ben-amir-shift-${date}-${stationHash}@ben-amir-shifts`;
}

export default defineTool({
  description: prompt`
    Add Ben Amir's shifts from one table to the family Google Calendar.
    Pass ALL of his shifts in the table in one call (an empty list is allowed).
    Each shift: day number, weekday label as printed in the table, and the station
    (column header, e.g. "פגיה", "יילודים", "מיון ב"). For a column under a
    "בוקר" heading, the station must start with "בוקר" (e.g. "בוקר קרדיאלים").
    Morning ("בוקר") shifts become 08:00-13:00 events; all other shifts,
    including regular Friday shifts, become all-day events.
    Also writes a summary event for today. Only adds: shifts already in the
    calendar are never removed, and re-sending a table creates no duplicates.
    When the month's total of regular shifts (morning shifts not counted; this
    table plus earlier tables of the same month) is below 5 or above 7, it adds
    an alert event with a phone notification.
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
      if (isMorningShift(station)) {
        return {
          uid,
          title,
          kind: "timed",
          start: israelTimeToUtc(year, month, s.day, MORNING_START_HOUR),
          end: israelTimeToUtc(year, month, s.day, MORNING_END_HOUR),
        };
      }
      return { uid, title, kind: "allDay", date };
    });

    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    const monthLabel = `${HEBREW_MONTHS[month - 1]} ${year}`;
    const recordKey = `shifts:${monthKey}`;
    const previous = ((await ctx.host.kv.get(recordKey)) as MonthRecord | undefined)?.shifts ?? [];
    const monthShifts = [...previous];
    for (const s of shifts) {
      const date = isoDate(year, month, s.day);
      const station = s.station.trim();
      if (!monthShifts.some(m => m.date === date && m.station === station)) {
        monthShifts.push({ date, weekday: s.weekday, station });
      }
    }
    monthShifts.sort((a, b) => a.date.localeCompare(b.date));
    const monthTotal = monthShifts.filter(m => !isMorningShift(m.station)).length;
    const monthLines = monthShifts.map(m => `${Number(m.date.slice(8))}/${month} (${m.weekday}) - ${m.station}`);

    const today = todayInIsrael();
    const summaryTitle =
      shifts.length > 0
        ? `סוכן התורנויות: נקלטו ${shifts.length} תורנויות מהטבלה ל${monthLabel} (סה"כ בחודש בלי שישי בוקר: ${monthTotal})`
        : `סוכן התורנויות: לא נמצאו תורנויות של בן אמיר בטבלה ל${monthLabel} (סה"כ בחודש בלי שישי בוקר: ${monthTotal})`;
    const summary: CalendarEvent = {
      uid: `ben-amir-summary-${monthKey}@ben-amir-shifts`,
      title: summaryTitle,
      description: monthLines.join("\n"),
      kind: "allDay",
      date: isoDate(today.year, today.month, today.day),
    };
    events.push(summary);

    const alertUid = `ben-amir-alert-${monthKey}@ben-amir-shifts`;
    let alertTitle: string | undefined;
    if (monthTotal < MIN_SHIFTS_PER_MONTH) {
      alertTitle = `⚠️ סוכן התורנויות: רק ${monthTotal} תורנויות לבן אמיר ב${monthLabel}, בלי שישי בוקר (פחות מ-${MIN_SHIFTS_PER_MONTH})`;
    } else if (monthTotal > MAX_SHIFTS_PER_MONTH) {
      alertTitle = `⚠️ סוכן התורנויות: ${monthTotal} תורנויות לבן אמיר ב${monthLabel}, בלי שישי בוקר (יותר מ-${MAX_SHIFTS_PER_MONTH})`;
    }
    if (alertTitle) {
      const start = new Date(Date.now() + ALERT_DELAY_MS);
      events.push({
        uid: alertUid,
        title: alertTitle,
        description: monthLines.join("\n"),
        kind: "timed",
        start,
        end: new Date(start.getTime() + ALERT_LENGTH_MS),
        popupAtStart: true,
      });
    }

    let client;
    try {
      client = await openCalendar(ctx.host.kv);
      for (const event of events) await client.put(event);
      if (!alertTitle) await client.remove(alertUid);
    } catch (error) {
      if (error instanceof CalendarConfigError) return { ok: false, written: 0, error: error.message };
      throw error;
    }
    await ctx.host.kv.put(recordKey, { shifts: monthShifts } satisfies MonthRecord);

    return {
      ok: true,
      calendar: client.calendar.name,
      month: monthLabel,
      shiftsWritten: shifts.length,
      monthTotal,
      alert: alertTitle ?? null,
      events: events.map(e =>
        e.kind === "allDay"
          ? { title: e.title, date: e.date, allDay: true }
          : { title: e.title, start: e.start.toISOString(), end: e.end.toISOString(), allDay: false },
      ),
    };
  },
});
