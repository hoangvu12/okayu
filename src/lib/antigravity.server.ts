import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getAntigravityClient } from "./credentials.server";

/**
 * Antigravity (Google Code Assist) provider — free Gemini access for the
 * signed-in Google account. Copied from the noaura project.
 *
 * Wraps @ai-sdk/google with a custom fetch that:
 *   1. rewrites the request URL to the Code Assist endpoint,
 *   2. wraps the Gemini request body in the Code Assist envelope,
 *   3. injects the OAuth bearer token + Antigravity headers,
 *   4. unwraps the `{ response: ... }` envelope from the JSON/SSE response.
 */

// The Antigravity installed-app OAuth client id/secret live in `.env`
// (OKAYU_ANTIGRAVITY_CLIENT_ID / _SECRET), read via getAntigravityClient(), so
// the repo carries no credentials.

export const ANTIGRAVITY_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "openid",
];

// Code Assist host. Overridable via OKAYU_CODE_ASSIST_HOST for testing against
// Google's staging host (`https://daily-cloudcode-pa.googleapis.com`), which
// carries models before they finish rolling out to prod — currently the whole
// Gemini 3.6 Flash line. Staging is a daily build: fine for evaluation, not for
// production traffic. Defaults to prod when unset.
const CODE_ASSIST_HOST =
  (typeof process !== "undefined" ? process.env?.OKAYU_CODE_ASSIST_HOST : "") ||
  "https://cloudcode-pa.googleapis.com";
const CODE_ASSIST_BASE = `${CODE_ASSIST_HOST}/v1internal`;
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ANTIGRAVITY_HEADERS: Record<string, string> = {
  "User-Agent": "antigravity",
  "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
  "Client-Metadata":
    '{"ideType":"ANTIGRAVITY","platform":"WINDOWS_AMD64","pluginType":"GEMINI"}',
};

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();
const projectCache = new Map<string, string>();

interface RefreshResponse {
  access_token: string;
  expires_in: number;
  scope?: string;
  token_type?: string;
}

/** Exchanges an Antigravity refresh token for a short-lived access token. */
export async function exchangeRefreshToken(
  refreshToken: string,
): Promise<{ accessToken: string; expiresIn: number }> {
  const { clientId, clientSecret } = await getAntigravityClient();
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Antigravity token refresh failed (${res.status}): ${body.slice(0, 200)}`,
    );
  }
  const json = (await res.json()) as RefreshResponse;
  return { accessToken: json.access_token, expiresIn: json.expires_in };
}

/** Returns a valid access token for the refresh token, refreshing if needed. */
async function getAccessToken(refreshToken: string): Promise<string> {
  const cached = tokenCache.get(refreshToken);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }
  const { accessToken, expiresIn } = await exchangeRefreshToken(refreshToken);
  tokenCache.set(refreshToken, {
    accessToken,
    expiresAt: Date.now() + expiresIn * 1000,
  });
  return accessToken;
}

interface LoadCodeAssistResponse {
  cloudaicompanionProject?: string;
}

/** Resolves (and caches) the Code Assist project id for the account. */
async function getProject(
  refreshToken: string,
  accessToken: string,
): Promise<string | undefined> {
  const cached = projectCache.get(refreshToken);
  if (cached) return cached;

  const res = await fetch(`${CODE_ASSIST_BASE}:loadCodeAssist`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...ANTIGRAVITY_HEADERS,
    },
    body: JSON.stringify({ metadata: { pluginType: "GEMINI" } }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Antigravity loadCodeAssist failed (${res.status}): ${body.slice(0, 200)}`,
    );
  }
  const json = (await res.json()) as LoadCodeAssistResponse;
  const project = json.cloudaicompanionProject;
  if (project) projectCache.set(refreshToken, project);
  return project;
}

export interface AntigravityModelInfo {
  id: string;
  name: string;
  description: string;
  /**
   * Fraction of this model's quota still available (1 = untouched, 0 = spent).
   * Code Assist drops the field once a model's quota is exhausted, so
   * `undefined` means "unknown or spent", never "full".
   */
  remainingFraction?: number;
  /** ISO-8601 instant at which this model's quota refills. */
  quotaResetTime?: string;
  supportsThinking?: boolean;
}

interface FetchAvailableModelsResponse {
  models?: Record<
    string,
    {
      displayName?: string;
      supportsThinking?: boolean;
      quotaInfo?: { remainingFraction?: number; resetTime?: string };
      isInternal?: boolean;
    }
  >;
}

const HIDDEN_MODEL_RE = /^(tab_|chat_)/;
const NON_CALLABLE_MODELS = new Set(["gemini-3.1-pro-high"]);
const NAME_OVERRIDES: Record<string, string> = {
  "gemini-pro-agent": "Gemini 3 Pro (High)",
  "gemini-3-flash-agent": "Gemini 3 Flash (High)",
};

/** Lists the chat models the signed-in account can call, newest first. */
export async function fetchAntigravityModels(
  refreshToken: string,
): Promise<AntigravityModelInfo[]> {
  const accessToken = await getAccessToken(refreshToken);
  // Keep the body empty. Passing `{project}` here also returns quota, but swaps
  // the response shape: it drops `displayName` and starts populating `isInternal`
  // (absent otherwise), which would silently change what the filter below hides.
  const res = await fetch(`${CODE_ASSIST_BASE}:fetchAvailableModels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...ANTIGRAVITY_HEADERS,
    },
    body: "{}",
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Antigravity fetchAvailableModels failed (${res.status}): ${body.slice(0, 200)}`,
    );
  }
  const json = (await res.json()) as FetchAvailableModelsResponse;
  const models = json.models ?? {};

  const result: AntigravityModelInfo[] = [];
  for (const [id, info] of Object.entries(models)) {
    if (HIDDEN_MODEL_RE.test(id)) continue;
    if (info.isInternal) continue;
    if (NON_CALLABLE_MODELS.has(id)) continue;
    result.push({
      id,
      name: NAME_OVERRIDES[id] ?? prettifyModelId(id),
      description: "",
      remainingFraction: info.quotaInfo?.remainingFraction,
      quotaResetTime: info.quotaInfo?.resetTime,
      supportsThinking: info.supportsThinking,
    });
  }

  const tier = (id: string) => {
    if (id === "gemini-3.1-pro-low") return 0;
    if (id === "gemini-pro-agent") return 1;
    if (/^gemini-3\.1-pro/.test(id)) return 2;
    if (/^gemini-3\.5/.test(id)) return 3;
    if (/^gemini-3-flash/.test(id)) return 4;
    if (/^gemini-3\.1/.test(id)) return 5;
    if (/^gemini-3/.test(id)) return 6;
    if (/^gemini-2\.5/.test(id)) return 7;
    if (/^claude/.test(id)) return 8;
    if (/^gpt/.test(id)) return 9;
    return 10;
  };
  result.sort((a, b) => {
    const t = tier(a.id) - tier(b.id);
    return t !== 0 ? t : a.id.localeCompare(b.id);
  });
  return result;
}

/** Turns a model id like "gemini-3.1-pro-low" into "Gemini 3.1 Pro (Low)". */
function prettifyModelId(id: string): string {
  const suffixMatch = id.match(/-(low|high|medium|extra-low)$/);
  const suffix = suffixMatch
    ? ` (${suffixMatch[1].replace(/(^|-)\w/g, (m) => m.toUpperCase())})`
    : "";
  const base = suffixMatch ? id.slice(0, suffixMatch.index) : id;
  const pretty = base
    .split("-")
    .map((part) =>
      /^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(" ");
  return pretty + suffix;
}

let requestCounter = 0;
function nextRequestId(): string {
  requestCounter += 1;
  return `okayu-${requestCounter}-${process.pid}`;
}

/** Rewrites a streamed SSE body, unwrapping each `data: {response:...}` event. */
function unwrapSseStream(
  body: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  const rewriteLine = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return line;
    try {
      const parsed = JSON.parse(payload);
      const inner = parsed.response ?? parsed;
      return `data: ${JSON.stringify(inner)}`;
    } catch {
      return line;
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            controller.enqueue(encoder.encode(rewriteLine(line) + "\n"));
          }
        }
        if (buffer) controller.enqueue(encoder.encode(rewriteLine(buffer)));
      } catch (err) {
        controller.error(err);
        return;
      }
      controller.close();
    },
  });
}

function makeAntigravityFetch(refreshToken: string): typeof fetch {
  return async (input, init) => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const modelMatch = urlStr.match(/models\/([^:]+):/);
    const methodMatch = urlStr.match(
      /:(streamGenerateContent|generateContent|countTokens)/,
    );
    const modelId = modelMatch?.[1];
    const method = methodMatch?.[1];

    if (!modelId || !method) {
      return fetch(input as RequestInfo, init);
    }

    const accessToken = await getAccessToken(refreshToken);
    const project = await getProject(refreshToken, accessToken);

    const isStream = method === "streamGenerateContent";
    const targetUrl = `${CODE_ASSIST_BASE}:${method}${isStream ? "?alt=sse" : ""}`;

    const innerRequest = init?.body ? JSON.parse(init.body as string) : {};
    const wrapped = {
      model: modelId,
      project,
      request: innerRequest,
      userAgent: "antigravity",
      requestId: nextRequestId(),
    };

    const res = await fetch(targetUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...ANTIGRAVITY_HEADERS,
      },
      body: JSON.stringify(wrapped),
      signal: init?.signal ?? undefined,
    });

    if (!res.ok || !res.body) return res;

    if (isStream) {
      return new Response(unwrapSseStream(res.body), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }

    const json = await res.json();
    const inner = json.response ?? json;
    return new Response(JSON.stringify(inner), {
      status: res.status,
      statusText: res.statusText,
      headers: { "Content-Type": "application/json" },
    });
  };
}

/**
 * Creates an AI SDK language model backed by Antigravity / Code Assist.
 * `credential` is the Antigravity OAuth refresh token.
 */
export function createAntigravityModel(credential: string, modelId: string) {
  const provider = createGoogleGenerativeAI({
    apiKey: "antigravity-oauth",
    fetch: makeAntigravityFetch(credential),
  });
  return provider(modelId);
}
