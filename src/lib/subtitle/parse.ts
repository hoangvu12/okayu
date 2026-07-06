// Subtitle parsing with "structural separation": we extract ONLY the dialogue
// text of each cue. Timecodes, cue numbers/ids, ASS headers and styling stay
// local and are re-assembled verbatim in rebuild(), so the model can never
// disturb the timeline no matter what it returns.

export type SubtitleFormat = "srt" | "vtt" | "ass";

export type BilingualMode = "none" | "above" | "below";

export interface RebuildOptions {
  bilingual?: BilingualMode;
  /**
   * ASS/SSA only: when set, rewrite every Style's Fontname (and any inline
   * `{\fn...}` override) to this font, and normalize CJK Encoding fields to 1.
   * JP anime styles ship CJK fonts (MS PGothic, A-OTF…) with Encoding 128
   * (Shift-JIS); those fonts lack Vietnamese/Latin-Extended glyphs, so a
   * Japanese→Vietnamese translation renders as tofu boxes. Pointing the styles
   * at a Vietnamese-safe font (e.g. Arial) is the fix. Ignored for srt/vtt.
   */
  assFont?: string;
}

// Windows charsets that select a CJK codepage; meaningless for Latin text and
// can trip VSFilter-style font fallback, so we reset them to 1 (default).
const CJK_ENCODINGS = new Set(["128", "129", "130", "134", "136"]);

export interface SubtitleDoc {
  format: SubtitleFormat;
  /** Dialogue text per cue, in order. translations[i] maps to cues[i]. */
  cues: string[];
  /** Rebuild the full file, substituting each cue's text with its translation. */
  rebuild: (translations: string[], opts?: RebuildOptions) => string;
}

export function detectFormat(
  filename: string,
  content: string,
): SubtitleFormat {
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "vtt") return "vtt";
  if (ext === "ass" || ext === "ssa") return "ass";
  if (ext === "srt") return "srt";
  // Content sniff fallback.
  if (/^﻿?WEBVTT/.test(content)) return "vtt";
  if (/\[Script Info\]/i.test(content) || /^Dialogue:/m.test(content))
    return "ass";
  return "srt";
}

export function parseSubtitle(filename: string, content: string): SubtitleDoc {
  const format = detectFormat(filename, content);
  switch (format) {
    case "vtt":
      return parseVtt(content);
    case "ass":
      return parseAss(content);
    default:
      return parseSrt(content);
  }
}

// ---------------------------------------------------------------------------
// Bilingual composition helpers (SRT / VTT — newline separated)
// ---------------------------------------------------------------------------

function composeText(
  original: string,
  translation: string,
  mode: BilingualMode,
  sep: string,
): string {
  switch (mode) {
    case "above":
      return `${translation}${sep}${original}`;
    case "below":
      return `${original}${sep}${translation}`;
    default:
      return translation;
  }
}

// ---------------------------------------------------------------------------
// SRT
// ---------------------------------------------------------------------------

interface SrtBlock {
  index: string;
  timing: string;
  text: string;
  cueIndex: number; // position in the cues[] array, or -1 if no dialogue
}

function parseSrt(content: string): SubtitleDoc {
  const normalized = content.replace(/\r\n/g, "\n").replace(/^﻿/, "");
  const rawBlocks = normalized.split(/\n\s*\n/);
  const blocks: SrtBlock[] = [];
  const cues: string[] = [];

  for (const raw of rawBlocks) {
    const lines = raw.split("\n");
    // Drop leading/trailing empty lines within a block.
    while (lines.length && lines[0].trim() === "") lines.shift();
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length === 0) continue;

    let index = "";
    let timing = "";
    let textStart = 0;

    if (/^\d+$/.test(lines[0].trim()) && lines[1]?.includes("-->")) {
      index = lines[0];
      timing = lines[1];
      textStart = 2;
    } else if (lines[0].includes("-->")) {
      timing = lines[0];
      textStart = 1;
    } else {
      // Not a recognizable cue (stray content) — keep verbatim, no dialogue.
      blocks.push({ index: "", timing: "", text: raw, cueIndex: -1 });
      continue;
    }

    const text = lines.slice(textStart).join("\n");
    const cueIndex = cues.length;
    cues.push(text);
    blocks.push({ index, timing, text, cueIndex });
  }

  const rebuild = (translations: string[], opts?: RebuildOptions): string => {
    const mode = opts?.bilingual ?? "none";
    const out = blocks.map((b) => {
      if (b.cueIndex === -1) return b.text;
      const translated = translations[b.cueIndex] ?? b.text;
      const finalText = composeText(b.text, translated, mode, "\n");
      const head = b.index ? `${b.index}\n${b.timing}` : b.timing;
      return `${head}\n${finalText}`;
    });
    return out.join("\n\n") + "\n";
  };

  return { format: "srt", cues, rebuild };
}

// ---------------------------------------------------------------------------
// WebVTT
// ---------------------------------------------------------------------------

interface VttBlock {
  raw: string; // verbatim block (header, NOTE/STYLE/REGION, or non-cue)
  header?: string; // optional cue identifier + timing lines for a cue block
  text?: string;
  cueIndex: number;
}

function parseVtt(content: string): SubtitleDoc {
  const normalized = content.replace(/\r\n/g, "\n").replace(/^﻿/, "");
  const rawBlocks = normalized.split(/\n\s*\n/);
  const blocks: VttBlock[] = [];
  const cues: string[] = [];

  rawBlocks.forEach((raw, i) => {
    const trimmed = raw.trim();
    // First block is the WEBVTT header; NOTE/STYLE/REGION blocks are metadata,
    // never dialogue — keep them verbatim.
    if (
      i === 0 ||
      /^(WEBVTT|NOTE|STYLE|REGION)/.test(trimmed) ||
      !raw.includes("-->")
    ) {
      blocks.push({ raw, cueIndex: -1 });
      return;
    }

    const lines = raw.split("\n");
    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) {
      blocks.push({ raw, cueIndex: -1 });
      return;
    }
    // Everything up to and including the timing line is the header (optional
    // cue id + timing + cue settings); the rest is dialogue.
    const header = lines.slice(0, timingIdx + 1).join("\n");
    const text = lines.slice(timingIdx + 1).join("\n");
    const cueIndex = cues.length;
    cues.push(text);
    blocks.push({ raw, header, text, cueIndex });
  });

  const rebuild = (translations: string[], opts?: RebuildOptions): string => {
    const mode = opts?.bilingual ?? "none";
    const out = blocks.map((b) => {
      if (b.cueIndex === -1 || b.header === undefined) return b.raw;
      const translated = translations[b.cueIndex] ?? b.text ?? "";
      const finalText = composeText(b.text ?? "", translated, mode, "\n");
      return `${b.header}\n${finalText}`;
    });
    return out.join("\n\n") + "\n";
  };

  return { format: "vtt", cues, rebuild };
}

// ---------------------------------------------------------------------------
// ASS / SSA
// ---------------------------------------------------------------------------

interface AssLine {
  raw: string; // verbatim line for non-dialogue
  prefix?: string; // "Dialogue: <9 fields>," up to the Text field
  text?: string; // the Text field (may contain \N and {\...} override tags)
  cueIndex: number;
  isStyle?: boolean; // a [V4+ Styles] "Style:" line, eligible for font remap
}

function parseAss(content: string): SubtitleDoc {
  const normalized = content.replace(/\r\n/g, "\n").replace(/^﻿/, "");
  const lines = normalized.split("\n");
  const parsed: AssLine[] = [];
  const cues: string[] = [];

  // The [Events] Format line determines how many comma-separated fields precede
  // Text. Standard is 9 (Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,
  // Effect) then Text. We read it if present, else default to 9.
  let textFieldIndex = 9;
  let inEvents = false;

  // The [V4+ Styles] Format line locates the Fontname and Encoding columns in
  // each Style line. Standard ASS puts Fontname at index 1 and Encoding last;
  // we read the real positions when present and fall back to Fontname=1.
  let inStyles = false;
  let styleFontIndex = 1;
  let styleEncodingIndex = -1;

  for (const line of lines) {
    if (/^\[/.test(line.trim())) {
      inEvents = /^\[Events\]/i.test(line.trim());
      // Both SSA ([V4 Styles]) and ASS ([V4+ Styles]) carry Style lines.
      inStyles = /^\[V4\+? Styles\]/i.test(line.trim());
    }
    if (inEvents && /^Format:/i.test(line.trim())) {
      const fields = line
        .slice(line.indexOf(":") + 1)
        .split(",")
        .map((f) => f.trim().toLowerCase());
      const idx = fields.indexOf("text");
      if (idx !== -1) textFieldIndex = idx;
    }
    if (inStyles && /^Format:/i.test(line.trim())) {
      const fields = line
        .slice(line.indexOf(":") + 1)
        .split(",")
        .map((f) => f.trim().toLowerCase());
      const fi = fields.indexOf("fontname");
      if (fi !== -1) styleFontIndex = fi;
      const ei = fields.indexOf("encoding");
      if (ei !== -1) styleEncodingIndex = ei;
    }
    if (inStyles && /^Style:/i.test(line.trim())) {
      parsed.push({ raw: line, cueIndex: -1, isStyle: true });
      continue;
    }

    if (inEvents && /^(Dialogue|Comment):/i.test(line.trim())) {
      // Split into (textFieldIndex) leading fields + the Text remainder. Text
      // itself can contain commas, so we only split off the first N.
      const colon = line.indexOf(":");
      const keyword = line.slice(0, colon + 1); // "Dialogue:"
      const rest = line.slice(colon + 1);
      const parts = splitFirst(rest, ",", textFieldIndex);
      if (parts.length <= textFieldIndex) {
        parsed.push({ raw: line, cueIndex: -1 });
        continue;
      }
      const leading = parts.slice(0, textFieldIndex).join(",");
      const text = parts[textFieldIndex];
      // Only translate real Dialogue lines (skip Comment lines).
      if (/^Dialogue:/i.test(line.trim())) {
        const prefix = `${keyword}${leading},`;
        const cueIndex = cues.length;
        cues.push(text);
        parsed.push({ raw: line, prefix, text, cueIndex });
      } else {
        parsed.push({ raw: line, cueIndex: -1 });
      }
      continue;
    }

    parsed.push({ raw: line, cueIndex: -1 });
  }

  const rebuild = (translations: string[], opts?: RebuildOptions): string => {
    const mode = opts?.bilingual ?? "none";
    const font = opts?.assFont?.trim() || undefined;
    const out = parsed.map((l) => {
      if (l.isStyle && font) {
        return remapStyleLine(l.raw, styleFontIndex, styleEncodingIndex, font);
      }
      if (l.cueIndex === -1 || l.prefix === undefined) return l.raw;
      const translated = translations[l.cueIndex] ?? l.text ?? "";
      // ASS line breaks use the literal "\N".
      let finalText = composeText(l.text ?? "", translated, mode, "\\N");
      // Inline {\fn...} overrides re-select a font mid-line and would defeat
      // the Style-level remap, so point them at the target font too.
      if (font) finalText = finalText.replace(/\\fn[^\\}]*/gi, `\\fn${font}`);
      return `${l.prefix}${finalText}`;
    });
    return out.join("\n");
  };

  return { format: "ass", cues, rebuild };
}

/** Rewrite a Style line's Fontname to `font` and reset any CJK Encoding to 1. */
function remapStyleLine(
  raw: string,
  fontIndex: number,
  encodingIndex: number,
  font: string,
): string {
  const colon = raw.indexOf(":");
  if (colon === -1) return raw;
  const head = raw.slice(0, colon + 1); // "Style:"
  const fields = raw.slice(colon + 1).split(",");
  if (fontIndex >= 0 && fontIndex < fields.length) {
    // Preserve the field's leading whitespace, replace only the name.
    fields[fontIndex] = fields[fontIndex].replace(/^(\s*).*$/, `$1${font}`);
  }
  if (
    encodingIndex >= 0 &&
    encodingIndex < fields.length &&
    CJK_ENCODINGS.has(fields[encodingIndex].trim())
  ) {
    fields[encodingIndex] = fields[encodingIndex].replace(/\d+/, "1");
  }
  return head + fields.join(",");
}

/** Splits `str` on `sep` but only the first `n` times (keeps the remainder). */
function splitFirst(str: string, sep: string, n: number): string[] {
  const parts: string[] = [];
  let rest = str;
  for (let i = 0; i < n; i++) {
    const idx = rest.indexOf(sep);
    if (idx === -1) {
      parts.push(rest);
      return parts;
    }
    parts.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  parts.push(rest);
  return parts;
}
