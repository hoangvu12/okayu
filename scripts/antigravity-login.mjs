// One-time Antigravity (free Gemini) login. Starts a loopback server on
// localhost:8765, prints an auth URL; when you approve in the browser Google
// redirects back here, we exchange the code and write OKAYU_REFRESH_TOKEN to
// .env. Run once; after that the app just reads the token from .env.
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";

const ENV_PATH = path.join(process.cwd(), ".env");

// The Antigravity installed-app OAuth client — read from .env, not hardcoded.
function envVal(key) {
  if (process.env[key]) return process.env[key];
  try {
    const m = readFileSync(ENV_PATH, "utf8").match(
      new RegExp(`^${key}=(.*)$`, "m"),
    );
    return m ? m[1].trim() : undefined;
  } catch {
    return undefined;
  }
}
const CLIENT_ID = envVal("OKAYU_ANTIGRAVITY_CLIENT_ID");
const CLIENT_SECRET = envVal("OKAYU_ANTIGRAVITY_CLIENT_SECRET");
if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    "Set OKAYU_ANTIGRAVITY_CLIENT_ID and OKAYU_ANTIGRAVITY_CLIENT_SECRET in .env first (see .env.example).",
  );
  process.exit(1);
}
const REDIRECT_URI = "http://localhost:8799";
const SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "openid",
];

const b64 = (buf) => buf.toString("base64url");
const verifier = b64(randomBytes(48));
const challenge = b64(createHash("sha256").update(verifier).digest());
const state = b64(randomBytes(24));

const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authUrl.searchParams.set("client_id", CLIENT_ID);
authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authUrl.searchParams.set("response_type", "code");
authUrl.searchParams.set("scope", SCOPES.join(" "));
authUrl.searchParams.set("code_challenge", challenge);
authUrl.searchParams.set("code_challenge_method", "S256");
authUrl.searchParams.set("access_type", "offline");
authUrl.searchParams.set("prompt", "consent");
authUrl.searchParams.set("state", state);

async function upsertEnv(key, value) {
  let text = "";
  try {
    text = await readFile(ENV_PATH, "utf8");
  } catch {}
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  text = re.test(text)
    ? text.replace(re, line)
    : text.trimEnd() + (text.trim() ? "\n" : "") + line + "\n";
  await writeFile(ENV_PATH, text, "utf8");
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT_URI);
  const code = u.searchParams.get("code");
  if (!code) {
    res.writeHead(400).end("No code");
    return;
  }
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT_URI,
      }),
    });
    const json = await tokenRes.json();
    if (!tokenRes.ok || !json.refresh_token) {
      console.log("EXCHANGE_FAILED", JSON.stringify(json));
      res.writeHead(500).end("Token exchange failed. Check the terminal.");
      server.close();
      process.exit(1);
    }
    await upsertEnv("OKAYU_AUTH_TYPE", "antigravity");
    await upsertEnv("OKAYU_REFRESH_TOKEN", json.refresh_token);
    console.log("LOGIN_OK token_len=" + json.refresh_token.length);
    res.writeHead(200, { "Content-Type": "text/html" }).end(
      "<h2>Okayu: signed in ✓</h2><p>Token saved to .env. You can close this tab.</p>",
    );
    server.close();
    setTimeout(() => process.exit(0), 200);
  } catch (e) {
    console.log("ERROR", String(e));
    res.writeHead(500).end("Error");
    server.close();
    process.exit(1);
  }
});

server.listen(8799, () => {
  console.log("AUTH_URL " + authUrl.toString());
  console.log("Waiting for approval on http://localhost:8799 ...");
});
