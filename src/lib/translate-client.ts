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

/** Which stage of translateSubtitle is running, for progress display. */
export type TranslatePhase = "glossary" | "translate";

export interface TranslateOptions {
  sourceLang: string;
  targetLang: string;
  bilingual: BilingualMode;
  /**
   * Explicit cast/pronoun style guide to use verbatim. When omitted, one is
   * built automatically from the file's own dialogue before translating (see
   * translateSubtitle) — pass this only to override that with a cached or
   * hand-edited guide.
   */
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
  onPhase?: (phase: TranslatePhase) => void;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Build a cast/pronoun style guide from raw cue lines via /api/glossary. The
 * whole file's dialogue goes in one request so the model sees every character
 * at once; the returned markdown is injected into every translate batch so the
 * same relationship always resolves to the same pronoun.
 */
async function requestGlossary(
  cues: string[],
  sourceLang: string,
  targetLang: string,
  modelId: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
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
  /** The style guide actually applied (auto-built or the override), if any. */
  glossary?: string;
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
    onPhase,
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

  // Build a per-file style guide up front (unless the caller supplied one), so
  // every chunk translates against the same cast/pronoun sheet. Done once over
  // the whole file — a 20-line chunk can't stay consistent with the rest on its
  // own. A failed build is non-fatal: we translate without a guide rather than
  // failing the file.
  let styleGuide = glossary?.trim() || undefined;
  if (!styleGuide) {
    onPhase?.("glossary");
    try {
      styleGuide =
        (
          await requestGlossary(
            doc.cues,
            sourceLang,
            targetLang,
            modelId,
            signal,
          )
        ).trim() || undefined;
    } catch (e) {
      if (signal?.aborted) throw e;
      styleGuide = undefined;
    }
  }
  onPhase?.("translate");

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
          styleGuide,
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
    glossary: styleGuide,
  };
}
