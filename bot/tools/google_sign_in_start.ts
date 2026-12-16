import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { CalendarConfigError, startSignIn } from "../lib/google-auth.js";

export default defineTool({
  description: prompt`
    Start connecting the agent to the person's Google account (interactive chats only).
    Returns a sign-in link. Give it to the person with these steps: open the link,
    choose the Google account, if Google warns the app is unverified click
    "Advanced" then "Go to ... (unsafe)", click "Continue"/"Allow". The browser then
    shows a page that cannot load (localhost); copy the whole address from the
    address bar and paste it here. Then call google_sign_in_finish with it.
  `,
  inputSchema: z.object({}),
  effect: "idempotent",
  async execute(_input, ctx) {
    try {
      return { ok: true, signInUrl: await startSignIn(ctx.host.kv), validForMinutes: 15 };
    } catch (error) {
      if (error instanceof CalendarConfigError) return { ok: false, error: error.message };
      throw error;
    }
  },
});
