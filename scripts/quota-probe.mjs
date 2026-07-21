// Probe Code Assist for per-model quota. Verifies the hypothesis that
// `fetchAvailableModels` only returns `quotaInfo` when the request body carries
// the account's project id — the empty-body call still returns the full model
// catalogue, just with all quota silently omitted.
//
//   node scripts/quota-probe.mjs
//
// Prints only model ids + quota numbers. Never prints credentials.

import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const CODE_ASSIST_BASE = "https://cloudcode-pa.googleapis.com/v1internal";
const HEADERS = {
  "User-Agent": "antigravity",
  "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
  "Client-Metadata":
    '{"ideType":"ANTIGRAVITY","platform":"WINDOWS_AMD64","pluginType":"GEMINI"}',
};

const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    client_id: env.OKAYU_ANTIGRAVITY_CLIENT_ID,
    client_secret: env.OKAYU_ANTIGRAVITY_CLIENT_SECRET,
    refresh_token: env.OKAYU_REFRESH_TOKEN,
    grant_type: "refresh_token",
  }),
});
const tokenJson = await tokenRes.json();
if (!tokenJson.access_token) {
  console.error("token refresh failed:", tokenRes.status, Object.keys(tokenJson));
  process.exit(1);
}
const accessToken = tokenJson.access_token;
console.log("✓ access token acquired\n");

const auth = {
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/json",
  ...HEADERS,
};

// 1) Resolve the project id.
const loadRes = await fetch(`${CODE_ASSIST_BASE}:loadCodeAssist`, {
  method: "POST",
  headers: auth,
  body: JSON.stringify({ metadata: { pluginType: "GEMINI" } }),
});
const load = await loadRes.json();
console.log("loadCodeAssist keys:", Object.keys(load));
const project = load.cloudaicompanionProject;
console.log("project resolved:", project ? "YES" : "NO");
if (load.currentTier?.id) console.log("tier:", load.currentTier.id);
console.log();

// 2) Compare empty body vs project body.
async function probe(label, body) {
  const res = await fetch(`${CODE_ASSIST_BASE}:fetchAvailableModels`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify(body),
  });
  const json = await res.json();
  const entries = Object.entries(json.models ?? {});
  const withQuota = entries.filter(([, v]) => v.quotaInfo);
  console.log(
    `[${label}] status ${res.status} · ${entries.length} models · ${withQuota.length} with quotaInfo`,
  );
  if (entries[0]) console.log(`  model info keys: ${Object.keys(entries[0][1]).join(", ")}`);
  for (const [id, info] of withQuota) {
    const q = info.quotaInfo;
    console.log(
      `    ${id.padEnd(30)} ${((Number(q.remainingFraction) || 0) * 100).toFixed(1).padStart(6)}%` +
        (q.resetTime ? `  resets ${q.resetTime}` : "") +
        (q.isExhausted ? "  EXHAUSTED" : ""),
    );
  }
  console.log();
  return withQuota.length;
}

await probe("empty body", {});
if (project) await probe("with project", { project });
else console.log("(no project id — cannot run the with-project probe)");
