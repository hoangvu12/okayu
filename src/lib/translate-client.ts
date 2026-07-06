import pLimit from "p-limit";
import {
  parseSubtitle,
  type BilingualMode,
  type SubtitleFormat,
} from "./subtitle/parse";

/**
 * Client-side translation orchestration. Parsing and re-assembly happen here in
 * the browser (structural separation keeps the timeline safe); only batches of
 * dialogue text are sent to /api/translate, which does the AI call server-side.
 */

export interface TranslateOptions {
  sourceLang: string;
  targetLang: string;
  bilingual: BilingualMode;
  /** Optional cast/pronoun style guide sent with every batch for consistency. */
  glossary?: string;
  /** Optional per-request model override (else the server-configured model). */
  modelId?: string;
  /**
   * ASS/SSA only: remap styling fonts to this font so a Latin-script (e.g.
   * Vietnamese) translation of a JP anime file renders instead of tofu. Leave
   * undefined to keep original styling. See RebuildOptions.assFont.
   */
  assFont?: string;
  chunkSize?: number; // cues per request
  concurrency?: number; // parallel requests
  retries?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Build a cast/pronoun style guide from one or more subtitle files. Parsing
 * happens here (browser); only the dialogue lines go to /api/glossary. The
 * returned markdown is meant to be shown to the user to review/edit before it
 * is passed back into translation.
 */
export async function buildGlossary(
  inputs: { name: string; content: string }[],
  sourceLang: string,
  targetLang: string,
  modelId?: string,
  signal?: AbortSignal,
): Promise<string> {
  const cues: string[] = [];
  for (const f of inputs) {
    try {
      cues.push(...parseSubtitle(f.name, f.content).cues);
    } catch {
      // Skip anything unparseable; the rest still yields a usable guide.
    }
  }
  if (cues.length === 0) {
    throw new Error("No dialogue found to build a glossary from.");
  }
  const res = await fetch("/api/glossary", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines: cues, sourceLang, targetLang, modelId }),
    signal,
  });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(error || `Glossary build failed (${res.status})`);
  }
  const data = (await res.json()) as { glossary: string };
  return data.glossary;
}

export interface TranslateResult {
  format: SubtitleFormat;
  output: string; // rebuilt subtitle file
  cueCount: number;
}

async function translateChunk(
  lines: string[],
  sourceLang: string,
  targetLang: string,
  context: string | undefined,
  glossary: string | undefined,
  modelId: string | undefined,
  retries: number,
  signal?: AbortSignal,
): Promise<string[]> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines,
          sourceLang,
          targetLang,
          context,
          glossary,
          modelId,
        }),
        signal,
      });
      if (!res.ok) {
        const { error } = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(error || `Request failed (${res.status})`);
      }
      const data = (await res.json()) as { translations: string[] };
      return data.translations;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e as Error;
      // Exponential-ish backoff between attempts.
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastErr ?? new Error("Translation failed");
}

export async function translateSubtitle(
  filename: string,
  content: string,
  opts: TranslateOptions,
): Promise<TranslateResult> {
  const doc = parseSubtitle(filename, content);
  const {
    sourceLang,
    targetLang,
    bilingual,
    glossary,
    modelId,
    assFont,
    chunkSize = 20,
    concurrency = 5,
    retries = 2,
    onProgress,
    signal,
  } = opts;

  const total = doc.cues.length;
  if (total === 0) {
    return {
      format: doc.format,
      output: doc.rebuild([], { bilingual, assFont }),
      cueCount: 0,
    };
  }

  // Split cue indices into contiguous chunks.
  const chunks: { start: number; lines: string[] }[] = [];
  for (let i = 0; i < total; i += chunkSize) {
    chunks.push({ start: i, lines: doc.cues.slice(i, i + chunkSize) });
  }

  const translations = new Array<string>(total);
  let done = 0;
  const limit = pLimit(concurrency);

  await Promise.all(
    chunks.map((chunk) =>
      limit(async () => {
        // A little context from the tail of the previous chunk aids coherence.
        const ctxStart = Math.max(0, chunk.start - 2);
        const context =
          chunk.start > 0
            ? doc.cues.slice(ctxStart, chunk.start).join("\n")
            : undefined;

        const out = await translateChunk(
          chunk.lines,
          sourceLang,
          targetLang,
          context,
          glossary,
          modelId,
          retries,
          signal,
        );
        for (let j = 0; j < chunk.lines.length; j++) {
          translations[chunk.start + j] = out[j] ?? chunk.lines[j];
        }
        done += chunk.lines.length;
        onProgress?.(done, total);
      }),
    ),
  );

  return {
    format: doc.format,
    output: doc.rebuild(translations, { bilingual, assFont }),
    cueCount: total,
  };
}
