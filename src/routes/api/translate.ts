import { createFileRoute } from "@tanstack/react-router";
import { generateText } from "ai";
import { parse } from "@hoangvu12/yomi";
import { z } from "zod";
import { resolveModel } from "../../lib/ai.server";
import {
  loadCredentials,
  requireCredential,
} from "../../lib/credentials.server";

/**
 * Translate a batch of subtitle lines. The AI call runs entirely server-side;
 * credentials are read from the server-side store and never leave the server.
 *
 * Only dialogue text reaches this route — timecodes and structure are handled
 * on the client via structural separation, so the model can't touch the
 * timeline. We return one translation per input line, in order.
 *
 * We deliberately do NOT use constrained/JSON-mode decoding (generateObject).
 * Following BAML's Schema-Aligned Parsing idea: forcing the grammar token by
 * token makes the model spend capacity on the schema instead of the actual
 * translation, which hurts fluency on creative dialogue. Instead we let the
 * model emit JSON freely with generateText, then repair + coerce it into the
 * schema afterwards with yomi (jsonrepair + schema-walk). Be liberal in what
 * you accept; the ID-keyed mapping below absorbs any leftover slop.
 */

// Every model we benchmarked drops the literal `\N` line-break marker on a
// meaningful fraction of two-line cues (worst ~8%, best ~1%), collapsing a
// wrapped subtitle into one overlong line. We can't recover the model's intended
// break point, but we can stop the overlong line: if the source was wrapped and
// the translation came back flat, re-wrap it near the midpoint at a word
// boundary. Conservative — only fires when the target has NO break at all, so a
// model that kept even one break is left untouched.
function restoreLineBreaks(source: string, target: string): string {
  const wanted = (source.match(/\\N/g) ?? []).length;
  if (wanted === 0 || /\\N/.test(target)) return target;

  // Split into `wanted + 1` roughly equal parts at spaces. Greedy: place each
  // break at the space nearest the next even division of the remaining text.
  const parts = wanted + 1;
  const words = target.split(/(\s+)/); // keep separators so we can rejoin exactly
  const total = target.length;
  const out: string[] = [];
  let buf = "";
  let placed = 0;
  let consumed = 0;
  for (let i = 0; i < words.length; i++) {
    buf += words[i]!;
    consumed += words[i]!.length;
    const nextIsSpace = i + 1 < words.length && /^\s+$/.test(words[i + 1]!);
    // Target boundary for the next break, as a fraction of total length.
    const boundary = (total * (placed + 1)) / parts;
    if (nextIsSpace && placed < wanted && consumed >= boundary) {
      out.push(buf.trimEnd());
      buf = "";
      placed++;
      i++; // skip the separator we're replacing with the break
    }
  }
  if (buf.trim()) out.push(buf.trim());
  // If we couldn't place any break (e.g. no spaces), leave the text unchanged.
  return out.length > 1 ? out.join("\\N") : target;
}

const BodySchema = z.object({
  lines: z.array(z.string()).min(1),
  sourceLang: z.string().default("auto"),
  targetLang: z.string().min(1),
  /** Optional surrounding lines for coherence; not themselves translated. */
  context: z.string().optional(),
  /** Optional cast/pronoun style guide, applied to every batch for consistency. */
  glossary: z.string().optional(),
  /** Optional per-request model override (else the server-configured model). */
  modelId: z.string().optional(),
});

// ID-keyed result: each translation carries the id of the input line it belongs
// to, so we map back by id — not by array position. A split, merge, miscount, or
// reordering by the model can no longer shift the whole batch onto the wrong
// timecodes; at worst one line falls back to its original.
const ResultSchema = z.object({
  translations: z.array(
    z.object({
      id: z.number(),
      text: z.string(),
    }),
  ),
});

export const Route = createFileRoute("/api/translate")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: z.infer<typeof BodySchema>;
        try {
          body = BodySchema.parse(await request.json());
        } catch {
          return Response.json(
            { error: "Invalid request body." },
            { status: 400 },
          );
        }

        const creds = await loadCredentials();
        let credential: string;
        try {
          credential = requireCredential(creds);
        } catch (e) {
          return Response.json(
            { error: (e as Error).message },
            { status: 401 },
          );
        }

        const model = resolveModel({
          authType: creds.authType,
          credential,
          modelId: body.modelId ?? creds.modelId,
          baseURL: creds.baseURL,
        });

        const { lines, sourceLang, targetLang, context, glossary } = body;
        const items = lines.map((text, id) => ({ id, text }));
        const source =
          sourceLang && sourceLang !== "auto" ? `from ${sourceLang} ` : "";

        // Output instruction as a BAML-style type-definition block: describe the
        // shape the model should emit as a compact TypeScript-like schema with
        // the key rules folded in as inline comments, right where the model is
        // looking — clearer and cheaper than JSON Schema, and it keeps the
        // rules adjacent to the field they govern instead of in a separate list.
        const system = [
          "You are a professional subtitle translator.",
          `Translate the "text" of each item ${source}into ${targetLang}.`,
          "Keep the natural, spoken tone of dialogue. If an item is only markup/numbers or already in the target language, return its text unchanged. Do not add notes, numbering, or explanations.",
          glossary
            ? `\nStyle guide — follow it strictly for names, pronouns, and address terms so the whole file stays consistent:\n${glossary}\n`
            : "",
          "",
          "Answer with a JSON object using this schema:",
          "{",
          "  translations: [",
          "    {",
          "      id: int,       // echo the SAME id as the matching input item; every input id appears exactly once",
          "      text: string,  // one whole item as a SINGLE unit — never split or merge; preserve inline markup verbatim ({\\i1}, the literal \\N break, <i>); for a speaker-name prefix like （青葉）, keep the parentheses but render the name in the target language (（青葉）→（Aoba）)",
          "    }",
          "  ]",
          "}",
          "",
          "Output only that JSON object — a fenced code block is fine, surrounding prose is not.",
        ].join("\n");

        const prompt = [
          context
            ? `Context from preceding lines (for reference only, do NOT translate or return these):\n${context}\n`
            : "",
          "Translate these items and return one object per id:",
          JSON.stringify(items),
        ]
          .filter(Boolean)
          .join("\n");

        try {
          // Free-form generation (no schema constraint), then repair + coerce.
          // Low temperature keeps the model faithful — translating verbatim
          // rather than embellishing — which is what subtitles want (BAML's
          // first hallucination-reduction lever). Not 0: a little headroom
          // keeps dialogue natural instead of stilted.
          const { text } = await generateText({
            model,
            system,
            prompt,
            temperature: 0.3,
          });
          const result = parse(ResultSchema, text);
          if (!result.success) {
            throw new Error(
              `Could not parse model output: ${result.error ?? "unknown"}`,
            );
          }

          // Map strictly by id. Multiple outputs for one id (a split) are
          // rejoined onto that id; a missing id falls back to the original line.
          const byId = new Map<number, string[]>();
          for (const t of result.data.translations) {
            if (!byId.has(t.id)) byId.set(t.id, []);
            byId.get(t.id)!.push(t.text);
          }
          const translations = lines.map((orig, i) => {
            const translated = byId.get(i)?.join(" ");
            if (translated == null) return orig; // missing id → keep original
            return restoreLineBreaks(orig, translated);
          });

          return Response.json({ translations });
        } catch (e) {
          return Response.json(
            { error: `Translation failed: ${(e as Error).message}` },
            { status: 502 },
          );
        }
      },
    },
  },
});
