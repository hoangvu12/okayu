import { createFileRoute } from "@tanstack/react-router";
import { generateText } from "ai";
import { z } from "zod";
import { resolveModel } from "../../lib/ai.server";
import {
  loadCredentials,
  requireCredential,
} from "../../lib/credentials.server";

/**
 * Build a translation style guide (cast + relationship/pronoun matrix) from the
 * whole subtitle before translating. Languages like Vietnamese force a
 * relationship-specific choice of "I"/"you" that the source (often Japanese)
 * leaves implicit — so a 20-line batch can't stay consistent with the rest of
 * the file on its own. This pre-pass reads every cue once and produces a short,
 * human-editable sheet that then gets injected into every translate batch, so
 * the same relationship always resolves to the same pronoun.
 *
 * Output is free-form markdown (not a rigid schema): it's reference text the
 * user reviews/edits and we inject verbatim, so prose is the right shape.
 */

const BodySchema = z.object({
  lines: z.array(z.string()).min(1),
  sourceLang: z.string().default("auto"),
  targetLang: z.string().min(1),
  /** Optional per-request model override (else the server-configured model). */
  modelId: z.string().optional(),
});

export const Route = createFileRoute("/api/glossary")({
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
          return Response.json({ error: (e as Error).message }, { status: 401 });
        }

        const model = resolveModel({
          authType: creds.authType,
          credential,
          modelId: body.modelId ?? creds.modelId,
          baseURL: creds.baseURL,
        });

        const { lines, sourceLang, targetLang } = body;
        const source =
          sourceLang && sourceLang !== "auto" ? `${sourceLang} ` : "";

        const system = [
          `You are preparing a translation style guide for subtitles, ${source ? `from ${sourceLang} ` : ""}into ${targetLang}.`,
          `${targetLang} requires relationship-specific pronouns and address terms that the source often leaves implicit, so the same speaker must use the same self-reference throughout. Your job is to read the WHOLE dialogue and produce a short, consistent reference sheet — not to translate anything.`,
          "",
          "Do this:",
          "- Identify the recurring named characters. Speaker prefixes like （name） at the start of a line are the strongest signal of who is speaking.",
          `- For each character, in ${targetLang}, give: their role/relationship to others, how they refer to THEMSELVES, and how others should address them.`,
          "- Then list the key directed relationships (speaker → addressee) with the exact self / other pronouns to use for each side.",
          "- State a default fallback for lines whose speaker is unclear.",
          "",
          "Keep it tight — a scannable reference sheet a human can edit in under a minute, not an essay. Output GitHub-flavored markdown only.",
        ].join("\n");

        const numbered = lines.map((l, i) => `${i}: ${l}`).join("\n");
        const prompt = [
          "Here is the complete dialogue of the subtitle file. Produce the style guide.",
          "",
          numbered,
        ].join("\n");

        try {
          const { text } = await generateText({
            model,
            system,
            prompt,
            temperature: 0.4,
          });
          return Response.json({ glossary: text.trim() });
        } catch (e) {
          return Response.json(
            { error: `Glossary build failed: ${(e as Error).message}` },
            { status: 502 },
          );
        }
      },
    },
  },
});
