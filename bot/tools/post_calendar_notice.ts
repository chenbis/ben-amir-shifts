import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { CalendarConfigError, openCalendar } from "../lib/caldav.js";
import { isoDate, todayInIsrael } from "../lib/dates.js";
import { buildIcs } from "../lib/ics.js";

export default defineTool({
  description: prompt`
    Tell the family, through the calendar, that an unattended run could not add
    the shifts. Writes one all-day event today titled "סוכן התורנויות: <message>".
    Use only in unattended runs (iPhone Shortcut), and only when nothing was written.
    Keep the message short and in Hebrew.
  `,
  inputSchema: z.object({ message: z.string().min(1).max(120) }),
  effect: "idempotent",
  dryRunResult: ({ message }) => ({ ok: true, dryRun: true, message }),
  async execute({ message }, ctx) {
    const today = todayInIsrael();
    const date = isoDate(today.year, today.month, today.day);
    try {
      const client = await openCalendar(ctx.host.kv);
      await client.put(
        `ben-amir-notice-${date}@ben-amir-shifts`,
        buildIcs({ uid: `ben-amir-notice-${date}@ben-amir-shifts`, title: `סוכן התורנויות: ${message}`, kind: "allDay", date }),
      );
      return { ok: true, date };
    } catch (error) {
      if (error instanceof CalendarConfigError) return { ok: false, error: error.message };
      throw error;
    }
  },
});
