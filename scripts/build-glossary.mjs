// Build a cast/pronoun style guide from a subtitle file, for review before
// translating. Usage: node scripts/build-glossary.mjs <input> <out.md> <targetLang> [sourceLang]
// Parses the file, sends all cue text to /api/glossary, writes the markdown
// sheet. Edit the sheet by hand, then pass it to run-translate.mjs.
import { readFile, writeFile } from "node:fs/promises";

const [input, output, targetLang, sourceLang = "auto"] = process.argv.slice(2);
const BASE = process.env.OKAYU_BASE ?? "http://localhost:3011";

const content = (await readFile(input, "utf8"))
  .replace(/\r\n/g, "\n")
  .replace(/^﻿/, "");
const cues = [];
for (const raw of content.split(/\n\s*\n/)) {
  const lines = raw.split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) continue;
  let start = 0;
  if (/^\d+$/.test(lines[0].trim()) && lines[1]?.includes("-->")) start = 2;
  else if (lines[0].includes("-->")) start = 1;
  else continue;
  cues.push(lines.slice(start).join(" "));
}
console.log(`Parsed ${cues.length} cues from ${input}`);

const res = await fetch(`${BASE}/api/glossary`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ lines: cues, sourceLang, targetLang }),
});
const j = await res.json();
if (!res.ok) {
  console.error("ERROR", res.status, j.error);
  process.exit(1);
}
await writeFile(output, j.glossary + "\n", "utf8");
console.log(`Wrote ${output} (${j.glossary.length} chars) — review/edit, then translate.`);
