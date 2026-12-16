import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    egressDomains: ["caldav.icloud.com", "*.icloud.com"],
    secretNames: ["ICLOUD_APPLE_ID", "ICLOUD_APP_PASSWORD", "ICLOUD_CALENDAR_NAME", "SHORTCUT_SECRET"],
  },
});
