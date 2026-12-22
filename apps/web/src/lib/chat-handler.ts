import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createMCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import { NextResponse } from "next/server";
import { getBackendBaseUrl } from "./backend";
import { buildGenieSystemPrompt } from "./chat-prompt";
import {
  checkPlaceOrderGate,
  type GateMessageLike,
  type PlaceOrderArgs,
} from "./confirmation-gate";
import { detectLanguageMode } from "./language-mode";
import {
  createTurnFallbackModel,
  getErrorMeta,
  isFallbackableModelError,
  parseFallbackModels,
} from "./model-fallback";
import { getSessionTokenFromRequest } from "./session";
import { createDuplicateToolGuard } from "./tool-dedup";
import { trimToolResult } from "./trim-tool-result";

export const MAX_CHAT_STEPS = 6;
export const BUSY_ERROR_MESSAGE = "Genie is busy, try again in a moment";
export const TIMEOUT_ERROR_MESSAGE = "The request timed out. Please try again.";
export const BACKEND_WAKING_MESSAGE =
  "The ordering server is waking up or temporarily unavailable. Please try again in a moment.";
export const GENERIC_CHAT_ERROR_MESSAGE =
  "Something went wrong while talking to Genie. Please try again.";

function cleanErrorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function isRateLimitError(error: unknown): boolean {
  if (isFallbackableModelError(error)) {
    return true;
  }
  return (
    typeof error === "string" &&
    /\b429\b|\b503\b|rate limit|quota|resource_exhausted/i.test(error)
  );
}

export function isTimeoutError(error: unknown): boolean {
  const meta = getErrorMeta(error);
  return (
    meta.errorClass === "TimeoutError" ||
    meta.errorClass === "AbortError" ||
    /timed?\s*out|timeout|aborted/i.test(meta.message)
  );
}

export function getSafeStreamErrorMessage(error: unknown): string {
  if (isTimeoutError(error)) {
    return TIMEOUT_ERROR_MESSAGE;
  }
  if (isRateLimitError(error)) {
    return BUSY_ERROR_MESSAGE;
  }
  const meta = getErrorMeta(error);
  if (/econnrefused|enotfound|fetch failed|backend/i.test(meta.message)) {
    return BACKEND_WAKING_MESSAGE;
  }
  return GENERIC_CHAT_ERROR_MESSAGE;
}

function wrapToolsWithGateAndTrimmer(
  rawTools: Record<string, unknown>,
  messages: readonly GateMessageLike[],
): Record<string, unknown> {
  const wrapped: Record<string, unknown> = {};
  const dedupGuard = createDuplicateToolGuard();

  for (const [toolName, rawTool] of Object.entries(rawTools)) {
    if (typeof rawTool !== "object" || rawTool === null) {
      continue;
    }

    const toolDef = rawTool as Record<string, unknown>;
    const originalExecute = toolDef.execute;
    if (typeof originalExecute !== "function") {
      wrapped[toolName] = toolDef;
      continue;
    }

    // Omit outputSchema because we intentionally trim MCP output before returning it to Gemini.
    const nextTool: Record<string, unknown> = { ...toolDef };
    delete nextTool.outputSchema;

    nextTool.execute = async (args: unknown, options: unknown) => {
      const startMs = Date.now();

      const dupCheck = dedupGuard.check(toolName, args);
      if (dupCheck.hit) {
        console.log(
          `[chat] tool=${toolName} status=deduped durationMs=${Date.now() - startMs}`,
        );
        return dupCheck.result;
      }

      if (toolName === "place_order") {
        const decision = checkPlaceOrderGate({
          messages,
          args: (typeof args === "object" && args !== null
            ? args
            : {}) as PlaceOrderArgs,
        });

        if (!decision.allowed) {
          console.log(
            `[chat] tool=${toolName} status=blocked code=${decision.code} durationMs=${Date.now() - startMs}`,
          );
          return {
            error: {
              code: decision.code,
              message: decision.message,
              next_step:
                "Show the order preview (and any high-value or allergen warnings) and wait for the user's explicit yes.",
            },
          };
        }
      }

      try {
        const rawResult = await (
          originalExecute as (a: unknown, o: unknown) => Promise<unknown>
        )(args, options);
        const trimmed = trimToolResult(toolName, rawResult);
        const isErr =
          typeof trimmed === "object" &&
          trimmed !== null &&
          "error" in (trimmed as Record<string, unknown>);
        if (!isErr) {
          dedupGuard.onToolExecuted(toolName);
          dedupGuard.record(toolName, args, trimmed);
        }
        console.log(
          `[chat] tool=${toolName} status=${isErr ? "blocked" : "ok"} durationMs=${Date.now() - startMs}`,
        );
        return trimmed;
      } catch (error) {
        const meta = getErrorMeta(error);
        console.warn(
          `[chat] tool=${toolName} status=error durationMs=${Date.now() - startMs} class=${meta.errorClass} statusCode=${meta.status ?? "none"} message=${meta.message}`,
        );
        return {
          error: {
            code: "TOOL_ERROR",
            message: "The tool call could not be completed.",
            next_step: "Please try again shortly.",
          },
        };
      }
    };

    wrapped[toolName] = nextTool;
  }

  return wrapped;
}

export interface ChatHandlerDeps {
  backendUrl?: string;
  geminiModel?: string;
  geminiFallbackModels?: string;
  geminiApiKey?: string;
}

export async function handleChatRequest(
  request: Request,
  deps: ChatHandlerDeps = {},
): Promise<Response> {
  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return cleanErrorJson(401, "UNAUTHORIZED", "Please log in to use Genie chat.");
  }

  const primaryModelName = (deps.geminiModel ?? process.env.GEMINI_MODEL)?.trim();
  if (!primaryModelName) {
    return cleanErrorJson(
      503,
      "MODEL_NOT_CONFIGURED",
      "GEMINI_MODEL is not configured on the server. Set GEMINI_MODEL in your environment and try again.",
    );
  }

  const apiKey = (deps.geminiApiKey ?? process.env.GEMINI_API_KEY)?.trim();
  if (!apiKey) {
    return cleanErrorJson(
      503,
      "API_KEY_NOT_CONFIGURED",
      "GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in your environment and try again.",
    );
  }

  let backendUrl: string;
  try {
    backendUrl = getBackendBaseUrl(deps.backendUrl);
  } catch {
    return cleanErrorJson(
      503,
      "BACKEND_UNAVAILABLE",
      BACKEND_WAKING_MESSAGE,
    );
  }

  let body: { messages?: unknown };
  try {
    body = (await request.json()) as { messages?: unknown };
  } catch {
    return cleanErrorJson(400, "INVALID_REQUEST", "Invalid chat request body.");
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return cleanErrorJson(400, "INVALID_REQUEST", "Provide at least one chat message.");
  }

  const uiMessages = body.messages as UIMessage[];
  const languageMode = detectLanguageMode(uiMessages as unknown as GateMessageLike[]);
  const systemPrompt = buildGenieSystemPrompt(languageMode, new Date());

  const modelNames = parseFallbackModels(
    primaryModelName,
    deps.geminiFallbackModels ?? process.env.GEMINI_FALLBACK_MODELS,
  );
  const requestStartMs = Date.now();

  let mcpClient: Awaited<ReturnType<typeof createMCPClient>> | undefined;
  const closeClient = async () => {
    if (!mcpClient) return;
    const clientToClose = mcpClient;
    mcpClient = undefined;
    try {
      await clientToClose.close();
    } catch {
      // Ignore cleanup errors.
    }
  };

  try {
    // Token is passed strictly to the backend MCP HTTP header; never sent to Gemini, logged, or returned.
    mcpClient = await createMCPClient({
      transport: {
        type: "http",
        url: `${backendUrl}/mcp`,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });

    const rawTools = await mcpClient.tools();
    const wrappedTools = wrapToolsWithGateAndTrimmer(
      rawTools as Record<string, unknown>,
      uiMessages as unknown as GateMessageLike[],
    );

    const modelMessages = await convertToModelMessages(uiMessages);
    const googleProvider = createGoogleGenerativeAI({ apiKey });
    const turnModel = createTurnFallbackModel({
      models: modelNames.map((name) => googleProvider(name)),
    });

    const result = streamText({
      model: turnModel,
      system: systemPrompt,
      messages: modelMessages,
      tools: wrappedTools as Parameters<typeof streamText>[0]["tools"],
      stopWhen: stepCountIs(MAX_CHAT_STEPS),
      // Fallback handles candidate model switching before output without repeating completed tool calls.
      maxRetries: 0,
      onFinish: async () => {
        console.log(
          `[chat] finished lang=${languageMode} model=${turnModel.modelId} totalMs=${Date.now() - requestStartMs}`,
        );
        await closeClient();
      },
      onAbort: async () => {
        console.warn(`[chat] aborted totalMs=${Date.now() - requestStartMs}`);
        await closeClient();
      },
      onError: async (event) => {
        const meta = getErrorMeta(event.error);
        console.error(
          `[chat] stream-error model=${turnModel.modelId} totalMs=${Date.now() - requestStartMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
        );
        await closeClient();
      },
    });

    return result.toUIMessageStreamResponse({
      onError: (error) => {
        const meta = getErrorMeta(error);
        console.error(
          `[chat] response-error model=${turnModel.modelId} totalMs=${Date.now() - requestStartMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
        );
        return getSafeStreamErrorMessage(error);
      },
    });
  } catch (error) {
    await closeClient();
    const meta = getErrorMeta(error);
    console.error(
      `[chat] setup-error totalMs=${Date.now() - requestStartMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
    );
    if (isTimeoutError(error)) {
      return cleanErrorJson(504, "TIMEOUT", TIMEOUT_ERROR_MESSAGE);
    }
    if (isRateLimitError(error)) {
      return cleanErrorJson(429, "RATE_LIMITED", BUSY_ERROR_MESSAGE);
    }
    return cleanErrorJson(503, "BACKEND_UNAVAILABLE", BACKEND_WAKING_MESSAGE);
  }
}
