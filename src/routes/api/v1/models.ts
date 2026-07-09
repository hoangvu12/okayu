import { createFileRoute } from "@tanstack/react-router";
import {
  listModels,
  requireGatewayAuth,
  corsPreflight,
} from "../../../lib/openai-gateway.server";

/**
 * OpenAI-compatible `GET /v1/models` catalogue. Lists the models okayu can call
 * (the Antigravity account's list when signed in, else the configured model),
 * plus the `okayu` alias meaning "use the server default". Guarded by the same
 * optional gateway key as chat/completions.
 */
export const Route = createFileRoute("/api/v1/models")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const unauthorized = await requireGatewayAuth(request);
        if (unauthorized) return unauthorized;
        return listModels();
      },
      OPTIONS: () => corsPreflight(),
    },
  },
});
