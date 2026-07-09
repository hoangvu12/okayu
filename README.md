# Okayu — subtitle translator

Lean, batch subtitle translator for `.srt` / `.vtt` / `.ass`. Built on TanStack
Start + AI SDK + shadcn. A trimmed-down take on
[subtitle-translator](https://github.com/rockbenben/subtitle-translator): no
multi-tool site scaffolding, no i18n UI, no 24-provider matrix — just drop files,
translate, download.

## How it works

- **Structural separation** — files are parsed in the browser; only dialogue
  text is sent to the model. Timecodes, cue ids, ASS headers and styling stay
  local and are re-assembled verbatim, so the timeline can never break.
- **AI runs server-side** — the browser posts batches of lines to `/api/translate`;
  the model call happens on the server. Chunked + parallelized + retried, with
  ID-keyed mapping so a split/merge/miscount can never shift lines onto the wrong
  timecodes.
- **No constrained decoding** — following BAML's Schema-Aligned Parsing idea, the
  model emits JSON _freely_ (better fluency on creative dialogue) and the output
  is repaired + coerced with [yomi](https://github.com/hoangvu12/yomi), instead
  of forcing JSON-mode / `responseSchema` token-by-token.
- **Secrets stay on the server** — all credentials live in `.env`, never in the
  browser.

## Consistency glossary

Languages like Vietnamese force a relationship-specific choice of "I"/"you" that
the source (often Japanese) leaves implicit — so a 20-line batch can't stay
consistent with the rest of the file on its own. So every file is translated in
two passes automatically: a one-pass pre-read of the whole subtitle first builds
a **cast + pronoun style guide** (who addresses whom as what, how each character
refers to themselves, how speaker-name tags are romanized), which is then
injected into every batch so the same relationship always renders the same way.
It's built per file and cached per target language, so it only rebuilds when you
retranslate into a different language. (The CLI in `scripts/` still exposes the
glossary as a reviewable, hand-editable step — see below.)

## Quality presets (Antigravity)

A **Fast / Best** toggle maps to two Gemini tiers:

- **Fast** — `gemini-2.5-flash`: quick, perfect structure, good translation.
- **Best** — `gemini-3.1-pro-low`: markedly slower but more polished and
  detail-faithful.

The chosen model drives both the glossary pass and the translation.

## Providers

Set `OKAYU_AUTH_TYPE` in `.env`:

- `antigravity` — **free Gemini** via Google Code Assist OAuth. Paste your
  Antigravity refresh token into `OKAYU_REFRESH_TOKEN`. No API key. Provider
  logic reused from the noaura project.
- `api-key` — your own `OKAYU_GEMINI_API_KEY`.
- `openai-compatible` — `OKAYU_OPENAI_BASE_URL` (+ optional `OKAYU_OPENAI_API_KEY`)
  for OpenAI, OpenRouter, Ollama, LM Studio, etc.

See `.env.example`.

## OpenAI-compatible gateway (`/api/v1`)

Okayu also re-exposes its configured provider behind the standard OpenAI
`chat/completions` shape, so any OpenAI client can borrow whatever backend okayu
is set up with — including the **free Antigravity Gemini** path — by pointing its
base URL at `<okayu>/api/v1`.

- `POST /api/v1/chat/completions` — standard request/response, streaming and
  non-streaming (`stream: true` emits `chat.completion.chunk` SSE). The client's
  `messages` go straight to the model; the reply comes back in OpenAI format.
- `GET /api/v1/models` — lists the callable models (the Antigravity account's
  catalogue when signed in, else the configured model), plus an `okayu` alias.
- The `model` field is honored as a per-request override; send `"okayu"` (or
  `"default"` / `"auto"`) to fall back to the server's `OKAYU_MODEL_ID`.
- **Auth** — the underlying provider secret never leaves the server. Set
  `OKAYU_API_KEY` in `.env` to require callers to present it as
  `Authorization: Bearer <key>` (recommended for a public deploy, so you don't
  hand your Antigravity quota to the internet); leave it unset to keep the
  gateway open.

Quick check with curl:

```bash
curl http://localhost:3000/api/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"okayu","messages":[{"role":"user","content":"Translate to Vietnamese: Hello"}]}'
```

## Jimaku search (optional)

Set `OKAYU_JIMAKU_API_KEY` (from [jimaku.cc](https://jimaku.cc), account required)
and a **Jimaku** tab appears next to Upload. Search the catalogue by name
(English, romaji, or Japanese), pick a title, and pull its `.srt`/`.ass` files
straight into the queue — no manual download/upload round-trip. The key stays
server-side; the browser only talks to our own `/api/jimaku/*` proxy routes
(which also fetch the public download URLs to sidestep cross-origin requests).
Independent of the provider — works with any `OKAYU_AUTH_TYPE`.

## Run

```bash
npm install
cp .env.example .env   # paste your refresh token / key
npm run dev            # http://localhost:3000
```

## Deploy (Cloudflare Workers)

Builds with Nitro's `cloudflare_module` preset. Config lives in `wrangler.jsonc`
(name, custom domain, non-secret vars); the root config is merged into the
generated `.output/server/wrangler.json` at build.

```bash
npm run deploy            # build:cf + wrangler deploy
```

Secrets are **not** in the repo — set them once on the Worker (they land in
`process.env`, same as local `.env`):

```bash
wrangler secret put OKAYU_REFRESH_TOKEN --name okayu
wrangler secret put OKAYU_ANTIGRAVITY_CLIENT_ID --name okayu
wrangler secret put OKAYU_ANTIGRAVITY_CLIENT_SECRET --name okayu
wrangler secret put OKAYU_JIMAKU_API_KEY --name okayu   # optional: jimaku search
```

Note: the free-Gemini path runs on _your_ refresh token, so a public deployment
translates through your Antigravity quota.

## CLI (optional)

Mirrors the app for scripted/batch use:

```bash
# Build a reviewable cast/pronoun glossary from a file
node scripts/build-glossary.mjs in.srt glossary.md Vietnamese ja

# Translate a whole file (optionally with the glossary; OKAYU_MODEL overrides model)
node scripts/run-translate.mjs in.srt out.srt Vietnamese ja glossary.md
```

## Test the parsers

```bash
npx tsx scripts/parse-test.ts
```
