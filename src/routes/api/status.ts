import { createFileRoute } from "@tanstack/react-router";
import {
  loadCredentials,
  persistEnv,
  toStatus,
} from "../../lib/credentials.server";
import { fetchAntigravityModels } from "../../lib/antigravity.server";
import type { AuthType } from "../../lib/ai.server";

/**
 * Non-secret configuration status for the UI. Never returns raw credentials —
 * only whether each is present, the active provider, and (for Antigravity) the
 * catalogue of models the signed-in account can call.
 */
export const Route = createFileRoute("/api/status")({
  server: {
    handlers: {
      GET: async () => {
        const creds = await loadCredentials();
        const status = toStatus(creds);

        let models: { id: string; name: string }[] = [];
        if (creds.authType === "antigravity" && creds.refreshToken) {
          try {
            models = (await fetchAntigravityModels(creds.refreshToken)).map(
              (m) => ({ id: m.id, name: m.name }),
            );
          } catch {
            // Non-fatal: the UI still works, just without a model list.
            models = [];
          }
        }

        return Response.json({ ...status, models });
      },
      // Update non-secret config (active provider + model). Persists to .env.
      POST: async ({ request }) => {
        const body = (await request.json()) as {
          authType?: AuthType;
          modelId?: string;
        };
        if (body.authType) await persistEnv("OKAYU_AUTH_TYPE", body.authType);
        if (body.modelId) await persistEnv("OKAYU_MODEL_ID", body.modelId);
        return Response.json(toStatus(await loadCredentials()));
      },
    },
  },
});
