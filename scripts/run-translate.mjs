// Translate a whole subtitle file through the running okayu server.
// Usage: node scripts/run-translate.mjs <input> <output> <targetLang> [sourceLang]
// Mirrors the browser client: parse locally, POST batches to /api/translate,
// rebuild. Kept dependency-free by inlining a minimal SRT parse/rebuild (the
// demo file is .srt); for other formats use the app UI.
import { readFile, writeFile } from "node:fs/promises";

const [input, output, targetLang, sourceLang = "auto", glossaryPath] =
  process.argv.slice(2);
const BASE = process.env.OKAYU_BASE ?? "http://localhost:3011";
const CHUNK = 20;
const CONCURRENCY = 4;

const glossary = glossaryPath ? await readFile(glossaryPath, "utf8") : undefined;
if (glossary) console.log(`Using glossary: ${glossaryPath} (${glossary.length} chars)`);
const modelId = process.env.OKAYU_MODEL || undefined;
if (modelId) console.log(`Model override: ${modelId}`);

const content = (await readFile(input, "utf8")).replace(/\r\n/g, "\n").replace(/^﻿/, "");
const rawBlocks = content.split(/\n\s*\n/);
const blocks = [];
const cues = [];
for (const raw of rawBlocks) {
  const lines = raw.split("\n");
  while (lines.length && lines[0].trim() === "") lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (!lines.length) continue;
  let index = "", timing = "", start = 0;
  if (/^\d+$/.test(lines[0].trim()) && lines[1]?.includes("-->")) {
    index = lines[0]; timing = lines[1]; start = 2;
  } else if (lines[0].includes("-->")) {
    timing = lines[0]; start = 1;
  } else { blocks.push({ raw, cue: -1 }); continue; }
  const text = lines.slice(start).join("\n");
  blocks.push({ index, timing, cue: cues.length });
  cues.push(text);
}

console.log(`Parsed ${cues.length} cues from ${input}`);

const chunks = [];
for (let i = 0; i < cues.length; i += CHUNK) chunks.push({ start: i, lines: cues.slice(i, i + CHUNK) });

const translations = new Array(cues.length);
let done = 0;

async function doChunk(chunk) {
  const ctx = chunk.start > 0 ? cues.slice(Math.max(0, chunk.start - 2), chunk.start).join("\n") : undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${BASE}/api/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines: chunk.lines, sourceLang, targetLang, context: ctx, glossary, modelId }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const { translations: out } = await res.json();
      for (let j = 0; j < chunk.lines.length; j++) translations[chunk.start + j] = out[j] ?? chunk.lines[j];
      done += chunk.lines.length;
      process.stdout.write(`\r  translated ${done}/${cues.length}`);
      return;
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

// Simple concurrency pool.
let idx = 0;
async function worker() {
  while (idx < chunks.length) {
    const c = chunks[idx++];
    await doChunk(c);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
process.stdout.write("\n");

// Rebuild SRT.
const out = blocks
  .map((b) => {
    if (b.cue === -1) return b.raw;
    const head = b.index ? `${b.index}\n${b.timing}` : b.timing;
    return `${head}\n${translations[b.cue]}`;
  })
  .join("\n\n") + "\n";
await writeFile(output, out, "utf8");
console.log(`Wrote ${output}`);
