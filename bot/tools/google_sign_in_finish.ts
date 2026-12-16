import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { CalendarConfigError, finishSignIn } from "../lib/google-auth.js";

export default defineTool({
  description: prompt`
    Finish connecting Google: pass the full address (starting with http://localhost)
    that the person copied from the browser after approving the sign-in link from
    google_sign_in_start. Do not repeat the address back to the person.
  `,
  inputSchema: z.object({ redirectedTo: z.string().min(10) }),
  effect: "write",
  async execute({ redirectedTo }, ctx) {
    try {
      await finishSignIn(ctx.host.kv, redirectedTo);
      return { ok: true, message: "Google is connected. Shifts will be written to the calendar." };
    } catch (error) {
      if (error instanceof CalendarConfigError) return { ok: false, error: error.message };
      throw error;
    }
  },
});
