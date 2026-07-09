import { promises as fs } from "node:fs";
import path from "node:path";
import type { AuthType } from "./ai.server";

/**
 * Server-side credentials, sourced from `.env`. All secrets — the Antigravity
 * refresh token, the Gemini API key, the OpenAI-compatible key — live in the
 * env file on the server and NEVER travel to the browser. The client only sees
 * non-secret status (which provider is configured, whether a credential is
 * present, the model id).
 *
 * We read the `.env` file directly (server-only) so this works regardless of
 * how the framework loads env vars; process.env still takes precedence, so real
 * environment variables override the file in production.
 *
 * Recognized keys:
 *   OKAYU_AUTH_TYPE                 antigravity | api-key | openai-compatible
 *   OKAYU_MODEL_ID                 e.g. gemini-3.1-pro-low
 *   OKAYU_GEMINI_API_KEY           Google Gemini API key
 *   OKAYU_REFRESH_TOKEN            Antigravity OAuth refresh token (paste it in)
 *   OKAYU_ANTIGRAVITY_CLIENT_ID    Antigravity installed-app OAuth client id
 *   OKAYU_ANTIGRAVITY_CLIENT_SECRET  ...and its client secret
 *   OKAYU_OPENAI_BASE_URL          OpenAI-compatible base URL
 *   OKAYU_OPENAI_API_KEY           OpenAI-compatible key (optional for local servers)
 *   OKAYU_JIMAKU_API_KEY           jimaku.cc API key (optional; enables in-app search)
 *   OKAYU_API_KEY                  gateway access key (optional; guards /api/v1/*)
 */

export interface Credentials {
  authType: AuthType;
  modelId: string;
  apiKey?: string;
  refreshToken?: string;
  baseURL?: string;
  /** Optional jimaku.cc API key — enables in-app subtitle search (any provider). */
  jimakuApiKey?: string;
}

export interface CredentialsStatus {
  authType: AuthType;
  modelId: string;
  baseURL?: string;
  hasApiKey: boolean;
  hasRefreshToken: boolean;
  /** Whether jimaku.cc search is available (a key is configured server-side). */
  hasJimaku: boolean;
}

const ENV_PATH = path.join(process.cwd(), ".env");

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    // Strip surrounding quotes.
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

async function readEnvFile(): Promise<Record<string, string>> {
  try {
    return parseEnv(await fs.readFile(ENV_PATH, "utf8"));
  } catch {
    return {};
  }
}

export async function loadCredentials(): Promise<Credentials> {
  const file = await readEnvFile();
  const get = (k: string) => process.env[k] ?? file[k] ?? undefined;

  const authType = (get("OKAYU_AUTH_TYPE") ?? "antigravity") as AuthType;
  const modelId = get("OKAYU_MODEL_ID") ?? "gemini-3.1-pro-low";

  return {
    authType,
    modelId,
    apiKey: get("OKAYU_GEMINI_API_KEY"),
    refreshToken: get("OKAYU_REFRESH_TOKEN"),
    baseURL: get("OKAYU_OPENAI_BASE_URL"),
    jimakuApiKey: get("OKAYU_JIMAKU_API_KEY"),
    ...(authType === "openai-compatible"
      ? { apiKey: get("OKAYU_OPENAI_API_KEY") }
      : {}),
  };
}

/**
 * The jimaku.cc API key, or throws a user-facing error if it isn't configured.
 * Read via the same process.env-then-file path so it works both in local dev
 * (`.env`) and on Workers (a bound secret exposed through process.env).
 */
export async function getJimakuApiKey(): Promise<string> {
  const file = await readEnvFile();
  const key = process.env.OKAYU_JIMAKU_API_KEY ?? file.OKAYU_JIMAKU_API_KEY;
  if (!key) {
    throw new Error(
      "jimaku search is not configured (set OKAYU_JIMAKU_API_KEY).",
    );
  }
  return key;
}

/**
 * The gateway access key that guards the OpenAI-compatible `/api/v1/*` routes,
 * or `undefined` when none is configured. It is NOT a provider credential — it's
 * a shared secret an external client must present as
 * `Authorization: Bearer <key>` so a public deployment doesn't hand okayu's
 * provider quota to anyone who finds the URL. When unset the gateway is open,
 * matching the app's own `/api/translate` route.
 */
export async function getGatewayApiKey(): Promise<string | undefined> {
  const file = await readEnvFile();
  const key = process.env.OKAYU_API_KEY ?? file.OKAYU_API_KEY;
  return key && key.trim() ? key.trim() : undefined;
}

/**
 * The Antigravity installed-app OAuth client (id + secret). Not a per-user
 * secret — it's the desktop app's own client, required so refresh tokens minted
 * for Antigravity validate. Kept in `.env` (not source) so the public repo
 * carries no credentials; read via the same process.env-then-file path.
 */
export async function getAntigravityClient(): Promise<{
  clientId: string;
  clientSecret: string;
}> {
  const file = await readEnvFile();
  const get = (k: string) => process.env[k] ?? file[k] ?? undefined;
  const clientId = get("OKAYU_ANTIGRAVITY_CLIENT_ID");
  const clientSecret = get("OKAYU_ANTIGRAVITY_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new Error(
      "Antigravity needs OKAYU_ANTIGRAVITY_CLIENT_ID and OKAYU_ANTIGRAVITY_CLIENT_SECRET in .env.",
    );
  }
  return { clientId, clientSecret };
}

export function toStatus(c: Credentials): CredentialsStatus {
  return {
    authType: c.authType,
    modelId: c.modelId,
    baseURL: c.baseURL,
    hasApiKey: Boolean(c.apiKey),
    hasRefreshToken: Boolean(c.refreshToken),
    hasJimaku: Boolean(c.jimakuApiKey),
  };
}

/**
 * Returns the credential string the active auth type needs, or throws a
 * user-facing error if it isn't configured yet.
 */
export function requireCredential(c: Credentials): string {
  if (c.authType === "antigravity") {
    if (!c.refreshToken) throw new Error("Set OKAYU_REFRESH_TOKEN in .env.");
    return c.refreshToken;
  }
  if (c.authType === "openai-compatible") {
    if (!c.baseURL)
      throw new Error(
        "OpenAI-compatible provider needs OKAYU_OPENAI_BASE_URL in .env.",
      );
    return c.apiKey ?? "";
  }
  if (!c.apiKey) throw new Error("Set OKAYU_GEMINI_API_KEY in .env.");
  return c.apiKey;
}
