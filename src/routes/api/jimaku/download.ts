import { createFileRoute } from "@tanstack/react-router";
import { downloadFile } from "../../../lib/jimaku.server";

/**
 * Proxy a jimaku subtitle download. The file itself is public, but we fetch it
 * server-side to avoid a cross-origin request from the browser and to validate
 * the URL host. Returns the raw subtitle text, which the client parses exactly
 * like an uploaded file.
 */
export const Route = createFileRoute("/api/jimaku/download")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url).searchParams.get("url");
        if (!url) {
          return Response.json({ error: "Missing url." }, { status: 400 });
        }
        try {
          const text = await downloadFile(url);
          return new Response(text, {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: 502 });
        }
      },
    },
  },
});
