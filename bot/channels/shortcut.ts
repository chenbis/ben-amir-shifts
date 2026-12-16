import { defineChannel, POST, sharedSecretAuth } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";

const UNATTENDED_MESSAGE =
  "A new shift-schedule image arrived from the iPhone Shortcut. It is attached and also saved as " +
  "the workspace file named below. This is an unattended run: nobody can answer questions. " +
  "Follow the unattended procedure in your instructions.";

function sniffMimeType(bytes: Buffer): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("hex") === "89504e47") return "image/png";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (bytes.subarray(4, 8).toString("ascii") === "ftyp") return "image/heic";
  return undefined;
}

export default defineChannel({
  auth: [sharedSecretAuth({ header: "x-shortcut-secret", secret: "SHORTCUT_SECRET" })],
  routes: [
    POST("/schedule", {
      description: "Receive a shift-schedule image (base64) from the iPhone Shortcut",
      bodySchema: z.object({ image: z.string().min(100) }),
      handler: async (_request, { send, waitUntil, body }) => {
        const data = body.image.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
        const mimeType = sniffMimeType(Buffer.from(data.slice(0, 64), "base64"));
        if (!mimeType || mimeType === "image/heic") {
          console.warn(`shortcut: rejected image (${mimeType ?? "unknown type"}); convert to JPEG in the Shortcut`);
          return new Response(null, { status: 202 });
        }
        const fileName = `schedule.${mimeType.split("/")[1]}`;
        waitUntil(
          send(`${UNATTENDED_MESSAGE}\nWorkspace file: ${fileName}`, {
            title: "תורנויות מהאייפון",
            images: [{ data, mimeType }],
            workspaceFiles: { [fileName]: { encoding: "base64", data, mimeType } },
          }),
        );
        return new Response(null, { status: 202 });
      },
    }),
  ],
});
