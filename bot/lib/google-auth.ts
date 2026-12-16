import { createHash, randomBytes } from "node:crypto";
import type { HostKvApi } from "@grok/agent-sdk";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";
// Desktop OAuth clients may redirect to loopback without registering it; the page
// fails to load and the person copies the address back into the chat.
const REDIRECT_URI = "http://localhost";
const PENDING_KEY = "google:oauth:pending";
const TOKEN_KEY = "google:oauth:token";
const PENDING_TTL_MS = 15 * 60 * 1000;

export class CalendarConfigError extends Error {}

type Client = { clientId: string; clientSecret: string; tokenUrl: string };
type Pending = { state: string; verifier: string; exp: number };
type StoredToken = { refreshToken: string; savedAt: string };

function readClient(): Client {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const missing = [!clientId && "GOOGLE_OAUTH_CLIENT_ID", !clientSecret && "GOOGLE_OAUTH_CLIENT_SECRET"].filter(Boolean);
  if (missing.length > 0) throw new CalendarConfigError(`Missing secrets: ${missing.join(", ")}`);
  return { clientId: clientId!, clientSecret: clientSecret!, tokenUrl: process.env.GOOGLE_TOKEN_URL?.trim() || TOKEN_URL };
}

async function postToken(client: Client, params: Record<string, string>) {
  const response = await fetch(client.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...params }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  };
  return { ok: response.ok, status: response.status, body };
}

export async function startSignIn(kv: HostKvApi): Promise<string> {
  const client = readClient();
  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const pending: Pending = { state, verifier, exp: Date.now() + PENDING_TTL_MS };
  await kv.put(PENDING_KEY, pending);
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${params}`;
}

export async function finishSignIn(kv: HostKvApi, redirectedTo: string): Promise<void> {
  const client = readClient();
  let url: URL;
  try {
    url = new URL(redirectedTo.trim());
  } catch {
    throw new CalendarConfigError("That is not the address from the browser. Copy the whole address that starts with http://localhost.");
  }
  const error = url.searchParams.get("error");
  if (error) throw new CalendarConfigError(`Google sign-in was not approved (${error}).`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const pending = (await kv.get(PENDING_KEY)) as Pending | undefined;
  if (!code || !state) throw new CalendarConfigError("The address has no sign-in code. Copy the whole address.");
  if (!pending || pending.state !== state || pending.exp < Date.now()) {
    throw new CalendarConfigError("This sign-in link is old or was not created here. Start the sign-in again.");
  }

  const result = await postToken(client, {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: pending.verifier,
  });
  await kv.delete(PENDING_KEY);
  if (!result.ok || !result.body.refresh_token) {
    throw new CalendarConfigError(
      `Google did not complete the sign-in (HTTP ${result.status}${result.body.error ? `: ${result.body.error}` : ""}). Start again.`,
    );
  }
  const stored: StoredToken = { refreshToken: result.body.refresh_token, savedAt: new Date().toISOString() };
  await kv.put(TOKEN_KEY, stored);
}

export async function getAccessToken(kv: HostKvApi): Promise<string> {
  const client = readClient();
  const stored = (await kv.get(TOKEN_KEY)) as StoredToken | undefined;
  if (!stored?.refreshToken) {
    throw new CalendarConfigError("Not signed in to Google yet. In the playground, ask to connect Google.");
  }
  const result = await postToken(client, { grant_type: "refresh_token", refresh_token: stored.refreshToken });
  if (result.body.error === "invalid_grant") {
    throw new CalendarConfigError(
      "The Google sign-in expired or was revoked. In the playground, ask to connect Google again. " +
        'If this repeats every 7 days, set the Google app to "In production".',
    );
  }
  if (!result.ok || !result.body.access_token) {
    throw new CalendarConfigError(`Google token refresh failed (HTTP ${result.status}${result.body.error ? `: ${result.body.error}` : ""}).`);
  }
  return result.body.access_token;
}
