import {
  generateText,
  streamText,
  type ModelMessage,
  type LanguageModel,
} from "ai";
import { z } from "zod";
import { resolveModel } from "./ai.server";
import {
  loadCredentials,
  requireCredential,
  getGatewayApiKey,
} from "./credentials.server";

/**
 * OpenAI-compatible gateway. Exposes okayu's server-configured provider (free
 * Antigravity Gemini, a Gemini API key, or any OpenAI-compatible backend) behind
 * the standard `POST /v1/chat/completions` shape, so any OpenAI client — the
 * `@ai-sdk/openai-compatible` provider, `curl`, the OpenAI SDK — can drive it by
 * pointing its base URL at `<okayu>/api/v1`.
 *
 * The client sends OpenAI messages; we feed them straight to the resolved AI SDK
 * model via generateText/streamText and re-emit the result in OpenAI wire format.
 * Credentials never leave the server — the caller only presents the optional
 * gateway key (OKAYU_API_KEY), never the underlying provider secret.
 */

// Permissive: we accept the common OpenAI fields and ignore the rest rather than
// 400 on anything unfamiliar — a gateway should be liberal in what it accepts.
const MessageSchema = z.object({
  role: z.string(),
  // Content is a string for chat, or an array of parts (vision-style) whose text
  // we concatenate; either may be null for an assistant tool-call turn.
  content: z.union([z.string(), z.array(z.any()), z.null()]).optional(),
});

const ChatBodySchema = z.object({
  model: z.string().optional(),
  messages: z.array(MessageSchema).min(1),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  stream: z.boolean().optional(),
  // Anything else (frequency_penalty, presence_penalty, user, …) is ignored.
});

export type ChatBody = z.infer<typeof ChatBodySchema>;

// Sentinels a client may set as the model when it just wants okayu's own default
// — for clients that require *some* model string, this defers the choice to the
// server's OKAYU_MODEL_ID.
const DEFAULT_MODEL_SENTINELS = new Set(["", "okayu", "default", "auto"]);

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

/** OpenAI-shaped error envelope. */
function errorResponse(
  message: string,
  status: number,
  type = "invalid_request_error",
): Response {
  return jsonResponse({ error: { message, type, code: null } }, status);
}

/**
 * Enforces the optional gateway key. Returns `null` when the request may proceed,
 * or a ready-to-send 401 otherwise. When no key is configured the gateway is open.
 */
export async function requireGatewayAuth(
  request: Request,
): Promise<Response | null> {
  const key = await getGatewayApiKey();
  if (!key) return null;

  const header = request.headers.get("authorization") ?? "";
  const presented = header.replace(/^Bearer\s+/i, "").trim();
  if (presented !== key) {
    return errorResponse(
      "Incorrect API key provided.",
      401,
      "invalid_authentication",
    );
  }
  return null;
}

/** Flattens OpenAI content (string | parts[] | null) into a plain string. */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === "string"
          ? part
          : part && typeof part === "object" && "text" in part
            ? String((part as { text: unknown }).text ?? "")
            : "",
      )
      .join("");
  }
  return "";
}

/**
 * Maps OpenAI messages to AI SDK ModelMessages. Only text roles matter for
 * translation; tool/function turns are coerced to their text (or dropped when
 * empty) so an unusual client can't break the call.
 */
function toModelMessages(messages: ChatBody["messages"]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const m of messages) {
    const text = contentToText(m.content);
    if (m.role === "system" || m.role === "developer") {
      out.push({ role: "system", content: text });
    } else if (m.role === "assistant") {
      out.push({ role: "assistant", content: text });
    } else if (
      m.role === "user" ||
      m.role === "tool" ||
      m.role === "function"
    ) {
      if (text) out.push({ role: "user", content: text });
    } else {
      if (text) out.push({ role: "user", content: text });
    }
  }
  return out;
}

/** Resolves okayu's model, honouring a concrete client-requested model id. */
async function resolveGatewayModel(
  requested: string | undefined,
): Promise<{ model: LanguageModel; modelId: string }> {
  const creds = await loadCredentials();
  const credential = requireCredential(creds);

  const wanted = (requested ?? "").trim();
  const modelId = DEFAULT_MODEL_SENTINELS.has(wanted) ? creds.modelId : wanted;

  const model = resolveModel({
    authType: creds.authType,
    credential,
    modelId,
    baseURL: creds.baseURL,
  });
  return { model, modelId };
}

/** AI SDK finish reasons → OpenAI `finish_reason`. */
function toOpenAIFinishReason(reason: string | undefined): string {
  switch (reason) {
    case "length":
      return "length";
    case "content-filter":
      return "content_filter";
    case "tool-calls":
      return "tool_calls";
    default:
      return "stop";
  }
}

function newCompletionId(): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "")
      : Math.random().toString(36).slice(2);
  return `chatcmpl-${rand}`;
}

/**
 * Handles a chat-completions request end to end: auth, parse, resolve, generate
 * (streaming or not), and re-emit in OpenAI format. Any thrown provider error
 * becomes a 502 with an OpenAI error envelope.
 */
export async function handleChatCompletion(
  request: Request,
): Promise<Response> {
  const unauthorized = await requireGatewayAuth(request);
  if (unauthorized) return unauthorized;

  let body: ChatBody;
  try {
    body = ChatBodySchema.parse(await request.json());
  } catch (e) {
    return errorResponse(`Invalid request body: ${(e as Error).message}`, 400);
  }

  let model: LanguageModel;
  let modelId: string;
  try {
    ({ model, modelId } = await resolveGatewayModel(body.model));
  } catch (e) {
    // Missing/misconfigured server credentials — an auth problem on our side.
    return errorResponse((e as Error).message, 401, "invalid_authentication");
  }

  const messages = toModelMessages(body.messages);
  const maxOutputTokens = body.max_completion_tokens ?? body.max_tokens;
  const created = Math.floor(Date.now() / 1000);

  if (body.stream) {
    return streamChatCompletion({
      model,
      modelId,
      messages,
      temperature: body.temperature,
      topP: body.top_p,
      maxOutputTokens,
      created,
      signal: request.signal,
    });
  }

  try {
    const result = await generateText({
      model,
      messages,
      temperature: body.temperature,
      topP: body.top_p,
      maxOutputTokens,
      abortSignal: request.signal,
    });

    const promptTokens = result.usage?.inputTokens ?? 0;
    const completionTokens = result.usage?.outputTokens ?? 0;

    return jsonResponse({
      id: newCompletionId(),
      object: "chat.completion",
      created,
      model: modelId,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: result.text },
          finish_reason: toOpenAIFinishReason(result.finishReason),
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens:
          result.usage?.totalTokens ?? promptTokens + completionTokens,
      },
    });
  } catch (e) {
    return errorResponse(
      `Upstream provider error: ${(e as Error).message}`,
      502,
      "api_error",
    );
  }
}

interface StreamArgs {
  model: LanguageModel;
  modelId: string;
  messages: ModelMessage[];
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  created: number;
  signal: AbortSignal;
}

/** Streams the completion as OpenAI `chat.completion.chunk` SSE events. */
function streamChatCompletion(args: StreamArgs): Response {
  const {
    model,
    modelId,
    messages,
    temperature,
    topP,
    maxOutputTokens,
    created,
  } = args;
  const id = newCompletionId();
  const encoder = new TextEncoder();

  const chunk = (choice: Record<string, unknown>) =>
    encoder.encode(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model: modelId,
        choices: [choice],
      })}\n\n`,
    );

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const result = streamText({
          model,
          messages,
          temperature,
          topP,
          maxOutputTokens,
          abortSignal: args.signal,
        });

        // Opening chunk carries the assistant role, then text deltas follow.
        controller.enqueue(
          chunk({
            index: 0,
            delta: { role: "assistant" },
            finish_reason: null,
          }),
        );
        for await (const delta of result.textStream) {
          if (delta)
            controller.enqueue(
              chunk({
                index: 0,
                delta: { content: delta },
                finish_reason: null,
              }),
            );
        }
        const finish = toOpenAIFinishReason(await result.finishReason);
        controller.enqueue(
          chunk({ index: 0, delta: {}, finish_reason: finish }),
        );
      } catch (e) {
        // Mid-stream failure: emit an SSE error event so the client sees a reason.
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              error: {
                message: `Upstream provider error: ${(e as Error).message}`,
                type: "api_error",
              },
            })}\n\n`,
          ),
        );
      } finally {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...CORS_HEADERS,
    },
  });
}

/**
 * The `GET /v1/models` catalogue. Advertises whatever okayu can actually call:
 * the Antigravity account's model list when signed in, otherwise the single
 * configured model. Always includes the `okayu` alias for "use the server default".
 */
export async function listModels(): Promise<Response> {
  const creds = await loadCredentials();
  const ids = new Set<string>(["okayu"]);
  if (creds.modelId) ids.add(creds.modelId);

  if (creds.authType === "antigravity" && creds.refreshToken) {
    try {
      const { fetchAntigravityModels } = await import("./antigravity.server");
      for (const m of await fetchAntigravityModels(creds.refreshToken)) {
        ids.add(m.id);
      }
    } catch {
      // Non-fatal: fall back to just the configured model + alias.
    }
  }

  const created = Math.floor(Date.now() / 1000);
  return jsonResponse({
    object: "list",
    data: [...ids].map((id) => ({
      id,
      object: "model",
      created,
      owned_by: "okayu",
    })),
  });
}

/** Shared CORS preflight response for the gateway routes. */
export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
