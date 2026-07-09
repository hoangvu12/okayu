import { createFileRoute } from "@tanstack/react-router";
import {
  handleChatCompletion,
  corsPreflight,
} from "../../../../lib/openai-gateway.server";

/**
 * OpenAI-compatible chat-completions endpoint. Point any OpenAI client's base URL
 * at `<okayu>/api/v1` and it lands here as `/api/v1/chat/completions`, driving
 * okayu's configured provider — see src/lib/openai-gateway.server.ts for the
 * request/response translation.
 */
export const Route = createFileRoute("/api/v1/chat/completions")({
  server: {
    handlers: {
      POST: ({ request }) => handleChatCompletion(request),
      OPTIONS: () => corsPreflight(),
    },
  },
});
