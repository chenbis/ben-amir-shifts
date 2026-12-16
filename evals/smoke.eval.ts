import { readFileSync } from "node:fs";
import { defineEval } from "@grok/agent-sdk/evals";

const table = readFileSync(new URL("./fixtures/schedule-jan-2027.md", import.meta.url), "utf8");

const EXPECTED = [
  { day: 5, station: "פגיה" },
  { day: 14, station: "יילודים" },
  { day: 18, station: "פגיה" },
  { day: 25, station: "פגיה" },
  { day: 28, station: "פגיה" },
];

type ShiftInput = { year: number; month: number; shifts: { day: number; station: string }[] };

export default defineEval({
  tags: ["smoke"],
  description: "Finds exactly Ben Amir's 5 shifts in the January 2027 table and writes them after confirmation.",
  async test(t) {
    const first = await t.send(
      "זו טבלת התורנויות של החודש (בקובץ schedule.md). תוסיף ליומן את התורנויות של בן אמיר.",
      { workspaceFiles: { "schedule.md": table } },
    );
    first.expectOk();
    t.calledTool("match_month");
    t.notCalledTool("add_shifts_to_calendar");

    await t.send("כן");
    t.calledTool("add_shifts_to_calendar", {
      input: (input: unknown) => {
        const { year, month, shifts } = input as ShiftInput;
        const got = shifts.map(s => `${s.day}:${s.station.trim()}`).sort();
        const want = EXPECTED.map(s => `${s.day}:${s.station}`).sort();
        return year === 2027 && month === 1 && JSON.stringify(got) === JSON.stringify(want);
      },
    });
  },
});
