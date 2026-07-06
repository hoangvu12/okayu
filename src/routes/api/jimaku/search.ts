import { createFileRoute } from "@tanstack/react-router";
import { searchEntries } from "../../../lib/jimaku.server";

/**
 * Search the jimaku.cc subtitle catalogue by name. The API key stays server-side
 * (attached in jimaku.server); the browser only ever sees the mapped results.
 */
export const Route = createFileRoute("/api/jimaku/search")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const query = new URL(request.url).searchParams.get("q")?.trim();
        if (!query) {
          return Response.json({ error: "Missing search query." }, { status: 400 });
        }
        try {
          const entries = await searchEntries(query);
          return Response.json({ entries });
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: 502 });
        }
      },
    },
  },
});
