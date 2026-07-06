import { parseSubtitle } from "../src/lib/subtitle/parse";

let failed = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// Fake translator: uppercase, so we can see substitution while checking that
// structure (timings, ids, headers) is untouched.
const T = (cues: string[]) => cues.map((c) => c.toUpperCase());

// --- SRT ---
const srt = `1
00:00:01,000 --> 00:00:04,000
Hello world
second line

2
00:00:05,000 --> 00:00:06,500
Bye`;
{
  console.log("SRT:");
  const doc = parseSubtitle("a.srt", srt);
  check("2 cues", doc.cues.length === 2, `got ${doc.cues.length}`);
  check("multi-line cue joined", doc.cues[0] === "Hello world\nsecond line");
  const out = doc.rebuild(T(doc.cues));
  check("timings preserved", out.includes("00:00:01,000 --> 00:00:04,000"));
  check("index preserved", /^1\n/.test(out));
  check("dialogue translated", out.includes("HELLO WORLD\nSECOND LINE"));
  check("no leftover original", !out.includes("Hello world"));
  const bi = doc.rebuild(T(doc.cues), { bilingual: "below" });
  check(
    "bilingual keeps original then translation",
    bi.includes("Hello world\nsecond line\nHELLO WORLD\nSECOND LINE"),
  );
}

// --- VTT ---
const vtt = `WEBVTT

NOTE this is metadata, do not translate

cue-1
00:00:01.000 --> 00:00:04.000 align:start
Hello there

00:00:05.000 --> 00:00:06.000
Goodbye`;
{
  console.log("VTT:");
  const doc = parseSubtitle("a.vtt", vtt);
  check(
    "2 dialogue cues (NOTE skipped)",
    doc.cues.length === 2,
    `got ${doc.cues.length}`,
  );
  const out = doc.rebuild(T(doc.cues));
  check("WEBVTT header kept", out.startsWith("WEBVTT"));
  check(
    "NOTE block untouched",
    out.includes("NOTE this is metadata, do not translate"),
  );
  check(
    "cue id + settings kept",
    out.includes("cue-1") && out.includes("align:start"),
  );
  check("dialogue translated", out.includes("HELLO THERE"));
}

// --- ASS ---
const ass = `[Script Info]
Title: Test

[V4+ Styles]
Format: Name, Fontname
Style: Default,Arial

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\i1}Hello{\\i0}, world
Comment: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,should not translate
Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,Second line`;
{
  console.log("ASS:");
  const doc = parseSubtitle("a.ass", ass);
  check(
    "2 Dialogue cues (Comment skipped)",
    doc.cues.length === 2,
    `got ${doc.cues.length}`,
  );
  check(
    "text field extracted with tags",
    doc.cues[0] === "{\\i1}Hello{\\i0}, world",
  );
  const out = doc.rebuild(T(doc.cues));
  check("Script Info header kept", out.includes("[Script Info]"));
  check(
    "timing/style fields kept",
    out.includes("0,0:00:01.00,0:00:04.00,Default,,0,0,0,,"),
  );
  check("Comment line untouched", out.includes("should not translate"));
  check("dialogue translated", out.includes("{\\I1}HELLO{\\I0}, WORLD"));
}

// --- ASS font remap (JP anime styling → Vietnamese-safe font) ---
const assJp = `[Script Info]
Title: Test

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, Bold, Encoding
Style: Default,MS PGothic,48,&H00FFFFFF,0,128
Style: Sign,A-OTF Shin Go Pro,60,&H00FF0000,-1,128

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\fnA-OTF Ryumin Pro\\fs40}こんにちは
Dialogue: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,ありがとう`;
{
  console.log("ASS font remap:");
  const doc = parseSubtitle("jp.ass", assJp);
  // Identity translator: a real model preserves inline {\...} tags verbatim, so
  // we keep the cue text as-is to check the styling remap in isolation.
  const id = (cues: string[]) => cues;
  const out = doc.rebuild(id(doc.cues), { assFont: "Arial" });
  check("Style Fontname remapped", out.includes("Style: Default,Arial,48,"));
  check("second Style remapped", out.includes("Style: Sign,Arial,60,"));
  check("no JP style font left", !/MS PGothic|A-OTF Shin Go Pro/.test(out));
  check("Encoding 128 → 1", out.includes(",Arial,48,&H00FFFFFF,0,1"));
  check("other Encoding style too", out.includes(",Arial,60,&H00FF0000,-1,1"));
  check("inline \\fn remapped, \\fs kept", out.includes("{\\fnArial\\fs40}"));
  check("no inline JP font left", !out.includes("Ryumin"));

  // Without a font, styling is untouched (non-Latin targets, opt-out).
  const plain = doc.rebuild(id(doc.cues));
  check(
    "no-font: JP style preserved",
    plain.includes("Style: Default,MS PGothic,48,"),
  );
  check("no-font: Encoding 128 preserved", plain.includes(",0,128"));
  check(
    "no-font: inline \\fn preserved",
    plain.includes("{\\fnA-OTF Ryumin Pro\\fs40}"),
  );
}

console.log(failed === 0 ? "\nALL PASSED" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
