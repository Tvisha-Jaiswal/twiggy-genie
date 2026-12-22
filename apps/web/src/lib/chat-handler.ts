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
import { GENIE_SYSTEM_PROMPT } from "./chat-prompt";
import {
  checkPlaceOrderGate,
  type GateMessageLike,
  type PlaceOrderArgs,
} from "./confirmation-gate";
import { getSessionTokenFromRequest } from "./session";
import { trimToolResult } from "./trim-tool-result";

export const MAX_CHAT_STEPS = 6;
export const BUSY_ERROR_MESSAGE = "Genie is busy, try again in a moment";

function cleanErrorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function isRateLimitError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return typeof error === "string" && /\b429\b|rate limit|resource_exhausted/i.test(error);
  }

  const record = error as {
    statusCode?: unknown;
    status?: unknown;
    message?: unknown;
    lastError?: unknown;
    cause?: unknown;
  };

  if (record.statusCode === 429 || record.status === 429) {
    return true;
  }

  if (
    typeof record.message === "string" &&
    /\b429\b|rate limit|too many requests|resource_exhausted/i.test(record.message)
  ) {
    return true;
  }

  if (record.lastError && isRateLimitError(record.lastError)) {
    return true;
  }

  if (record.cause && isRateLimitError(record.cause)) {
    return true;
  }

  return false;
}

function getSafeStreamErrorMessage(error: unknown): string {
  if (isRateLimitError(error)) {
    return BUSY_ERROR_MESSAGE;
  }
  return "Something went wrong while talking to Genie. Please try again.";
}

function wrapToolsWithGateAndTrimmer(
  rawTools: Record<string, unknown>,
  messages: readonly GateMessageLike[],
): Record<string, unknown> {
  const wrapped: Record<string, unknown> = {};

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
      if (toolName === "place_order") {
        const decision = checkPlaceOrderGate({
          messages,
          args: (typeof args === "object" && args !== null
            ? args
            : {}) as PlaceOrderArgs,
        });

        if (!decision.allowed) {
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
        return trimToolResult(toolName, rawResult);
      } catch {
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

  const modelName = (deps.geminiModel ?? process.env.GEMINI_MODEL)?.trim();
  if (!modelName) {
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
      "Backend service is not configured. Please try again later.",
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
    // Token is passed strictly to the backend MCP HTTP header; never sent to Gemini or the browser.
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

    const result = streamText({
      model: googleProvider(modelName),
      system: GENIE_SYSTEM_PROMPT,
      messages: modelMessages,
      tools: wrappedTools as Parameters<typeof streamText>[0]["tools"],
      stopWhen: stepCountIs(MAX_CHAT_STEPS),
      maxRetries: 1,
      onFinish: async () => {
        await closeClient();
      },
      onAbort: async () => {
        await closeClient();
      },
      onError: async () => {
        await closeClient();
      },
    });

    return result.toUIMessageStreamResponse({
      onError: (error) => getSafeStreamErrorMessage(error),
    });
  } catch (error) {
    await closeClient();
    if (isRateLimitError(error)) {
      return cleanErrorJson(429, "RATE_LIMITED", BUSY_ERROR_MESSAGE);
    }
    return cleanErrorJson(
      503,
      "BACKEND_UNAVAILABLE",
      "Could not reach the ordering server. Please try again shortly.",
    );
  }
}
