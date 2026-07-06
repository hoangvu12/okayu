import { createFileRoute } from "@tanstack/react-router";
import { listFiles } from "../../../lib/jimaku.server";

/** List the subtitle files attached to a jimaku entry. */
export const Route = createFileRoute("/api/jimaku/files")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const id = Number(new URL(request.url).searchParams.get("id"));
        if (!Number.isInteger(id) || id <= 0) {
          return Response.json({ error: "Invalid entry id." }, { status: 400 });
        }
        try {
          const files = await listFiles(id);
          return Response.json({ files });
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: 502 });
        }
      },
    },
  },
});
