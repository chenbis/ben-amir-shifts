export const TIME_ZONE = "Asia/Jerusalem";

export const HEBREW_MONTHS = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
];

const WEEKDAY_LABELS: Record<string, number> = {
  "א": 0, "ראשון": 0,
  "ב": 1, "שני": 1,
  "ג": 2, "שלישי": 2,
  "ד": 3, "רביעי": 3,
  "ה": 4, "חמישי": 4,
  "ו": 5, "שישי": 5,
  "ש": 6, "שבת": 6,
};

export const FRIDAY = 5;

/** Hebrew weekday label as printed in the table ("א", "חמישי", "שבת"...) to 0=Sunday..6=Saturday. */
export function parseWeekday(label: string): number | undefined {
  const cleaned = label.replace(/^יום\s+/, "").replace(/['׳":.\s]/g, "");
  return WEEKDAY_LABELS[cleaned];
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Today's calendar date in Israel. */
export function todayInIsrael(now = new Date()): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** UTC instant for a wall-clock time in Israel (handles IST/IDT). */
export function israelTimeToUtc(year: number, month: number, day: number, hour: number): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour));
  const asIsrael = new Date(guess.toLocaleString("en-US", { timeZone: TIME_ZONE }));
  const asUtc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (asIsrael.getTime() - asUtc.getTime()));
}

export type MonthCandidate = { year: number; month: number; label: string };

/**
 * Months, from last month to 11 months ahead, whose weekdays agree with
 * every (day, weekday) row. Upcoming months (current month onward) come
 * first, nearest first; last month comes last.
 */
export function matchMonths(
  rows: { day: number; weekday: number }[],
  now = new Date(),
): MonthCandidate[] {
  const today = todayInIsrael(now);
  const upcoming: MonthCandidate[] = [];
  const past: MonthCandidate[] = [];
  for (let offset = -1; offset <= 11; offset++) {
    const index = today.year * 12 + (today.month - 1) + offset;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    const fits = rows.every(
      r => r.day <= daysInMonth(year, month) && weekdayOf(year, month, r.day) === r.weekday,
    );
    if (!fits) continue;
    const candidate = { year, month, label: `${HEBREW_MONTHS[month - 1]} ${year}` };
    (offset < 0 ? past : upcoming).push(candidate);
  }
  return [...upcoming, ...past];
}
