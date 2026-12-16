import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { matchMonths, parseWeekday } from "../lib/dates.js";

export default defineTool({
  description: prompt`
    Find which month and year a shift table belongs to, from its weekday column.
    Pass every row you can read: the day number and the weekday label exactly as
    printed ("א", "ב", "ג", "ד", "חמישי", "שישי", "שבת"...).
    Returns matching months, nearest upcoming first. Use the first one.
  `,
  inputSchema: z.object({
    rows: z
      .array(z.object({ day: z.number().int().min(1).max(31), weekday: z.string().min(1) }))
      .min(3),
  }),
  effect: "read",
  async execute({ rows }) {
    const unreadable = rows.filter(r => parseWeekday(r.weekday) === undefined);
    if (unreadable.length > 0) {
      return {
        ok: false,
        error: `Unknown weekday labels: ${unreadable.map(r => `${r.day}="${r.weekday}"`).join(", ")}`,
      };
    }
    const candidates = matchMonths(rows.map(r => ({ day: r.day, weekday: parseWeekday(r.weekday)! })));
    if (candidates.length === 0) {
      return {
        ok: false,
        error: "No month in the next year matches these weekdays. Re-read the day and weekday columns.",
      };
    }
    return { ok: true, best: candidates[0], candidates };
  },
});
