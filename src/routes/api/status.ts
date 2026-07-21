import { createFileRoute } from "@tanstack/react-router";
import { loadCredentials, toStatus } from "../../lib/credentials.server";
import { fetchAntigravityModels } from "../../lib/antigravity.server";

/**
 * Non-secret configuration status for the UI. Never returns raw credentials —
 * only whether each is present, the active provider, and (for Antigravity) the
 * catalogue of models the signed-in account can call.
 *
 * Read-only: all config lives in `.env` (or bound secrets on Workers) and is
 * never written back from the app. Model selection at runtime is a per-request
 * override, not persisted.
 */
export const Route = createFileRoute("/api/status")({
  server: {
    handlers: {
      GET: async () => {
        const creds = await loadCredentials();
        const status = toStatus(creds);

        let models: {
          id: string;
          name: string;
          remainingFraction?: number;
          quotaResetTime?: string;
          supportsThinking?: boolean;
        }[] = [];
        if (creds.authType === "antigravity" && creds.refreshToken) {
          try {
            models = (await fetchAntigravityModels(creds.refreshToken)).map(
              (m) => ({
                id: m.id,
                name: m.name,
                remainingFraction: m.remainingFraction,
                quotaResetTime: m.quotaResetTime,
                supportsThinking: m.supportsThinking,
              }),
            );
          } catch {
            // Non-fatal: the UI still works, just without a model list.
            models = [];
          }
        }

        return Response.json({ ...status, models });
      },
    },
  },
});
