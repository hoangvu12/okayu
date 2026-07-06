import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAntigravityModel } from "./antigravity.server";

export type AuthType = "api-key" | "antigravity" | "openai-compatible";

/**
 * Resolves an AI SDK language model from the client's chosen auth mode.
 * - api-key: user's own Google Gemini API key (stateless per request)
 * - antigravity: free Gemini via Google Code Assist OAuth (refresh token)
 * - openai-compatible: custom baseURL + key (OpenAI, OpenRouter, Ollama, …)
 */
export function resolveModel(opts: {
  authType: AuthType;
  credential: string;
  modelId: string;
  baseURL?: string;
}) {
  const { authType, credential, modelId, baseURL } = opts;

  if (authType === "openai-compatible") {
    if (!baseURL) {
      throw new Error("Base URL is required for the OpenAI-compatible provider");
    }
    const provider = createOpenAICompatible({
      name: "openai-compatible",
      baseURL,
      apiKey: credential || undefined,
    });
    return provider(modelId);
  }

  if (authType === "antigravity") {
    return createAntigravityModel(credential, modelId);
  }

  const google = createGoogleGenerativeAI({ apiKey: credential });
  return google(modelId);
}
