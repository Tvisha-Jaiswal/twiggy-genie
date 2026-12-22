import {
  createGoogleGenerativeAI,
  googleModelCapabilities,
} from "@ai-sdk/google";

// Derived directly from the installed @ai-sdk/google factory return type (no hardcoded spec version).
export type InstalledLanguageModel = ReturnType<
  ReturnType<typeof createGoogleGenerativeAI>
>;

export type FallbackCallOptions = Parameters<
  InstalledLanguageModel["doStream"]
>[0];

export function parseFallbackModels(
  primaryModel: string,
  fallbackEnv: string | undefined,
): string[] {
  const primary = primaryModel.trim();
  const seen = new Set<string>([primary]);
  const models = [primary];

  if (!fallbackEnv) {
    return models;
  }

  for (const part of fallbackEnv.split(",")) {
    const candidate = part.trim();
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      models.push(candidate);
    }
  }

  return models;
}

export function getErrorMeta(error: unknown): {
  errorClass: string;
  message: string;
  status: number | null;
} {
  if (typeof error !== "object" || error === null) {
    return {
      errorClass: typeof error,
      message: String(error),
      status: null,
    };
  }

  const record = error as {
    name?: unknown;
    constructor?: { name?: string };
    message?: unknown;
    statusCode?: unknown;
    status?: unknown;
    lastError?: unknown;
    cause?: unknown;
  };

  let status: number | null = null;
  if (typeof record.statusCode === "number") {
    status = record.statusCode;
  } else if (typeof record.status === "number") {
    status = record.status;
  } else if (record.lastError) {
    status = getErrorMeta(record.lastError).status;
  } else if (record.cause) {
    status = getErrorMeta(record.cause).status;
  }

  const errorClass =
    typeof record.name === "string" && record.name.length > 0
      ? record.name
      : (record.constructor?.name ?? "Error");

  const message =
    typeof record.message === "string"
      ? record.message
      : "Unknown model error";

  return { errorClass, message, status };
}

export function isFallbackableModelError(error: unknown): boolean {
  const { status, message } = getErrorMeta(error);
  if (status === 429 || status === 503) {
    return true;
  }

  if (/\b429\b|\b503\b|quota|resource_exhausted|rate limit|too many requests|overloaded|unavailable/i.test(message)) {
    return true;
  }

  if (typeof error === "object" && error !== null) {
    const record = error as { lastError?: unknown; cause?: unknown };
    if (record.lastError && isFallbackableModelError(record.lastError)) {
      return true;
    }
    if (record.cause && isFallbackableModelError(record.cause)) {
      return true;
    }
  }

  return false;
}

export function getMinimalThinkingConfig(
  modelId: string,
): Record<string, unknown> | null {
  // Gemini 2.5 models use thinkingBudget (0 disables thinking for fastest chat turns).
  if (modelId.startsWith("gemini-2.5-flash")) {
    return { thinkingBudget: 0 };
  }

  try {
    const caps = googleModelCapabilities(modelId) as {
      endpoints?: {
        generateContent?: {
          capabilities?: {
            reasoning?: { efforts?: readonly string[] };
          };
          providerOptions?: {
            thinkingConfig?: { support?: boolean | { condition?: string } };
          };
        };
      };
    };

    const gen = caps?.endpoints?.generateContent;
    if (gen?.providerOptions?.thinkingConfig?.support !== true) {
      return null;
    }

    const efforts = gen.capabilities?.reasoning?.efforts ?? [];
    if (efforts.includes("minimal")) {
      return { thinkingLevel: "minimal" };
    }
    if (efforts.includes("low")) {
      return { thinkingLevel: "low" };
    }
  } catch {
    // Unknown model ID: omit thinkingConfig safely.
  }

  return null;
}

function applyThinkingOption(
  modelId: string,
  options: FallbackCallOptions,
): FallbackCallOptions {
  const thinkingConfig = getMinimalThinkingConfig(modelId);
  if (!thinkingConfig) {
    return options;
  }

  const existingProviderOpts =
    (options.providerOptions as Record<string, Record<string, unknown>> | undefined) ?? {};
  const existingGoogleOpts = existingProviderOpts.google ?? {};

  return {
    ...options,
    providerOptions: {
      ...existingProviderOpts,
      google: {
        ...existingGoogleOpts,
        thinkingConfig: {
          ...thinkingConfig,
          ...(existingGoogleOpts.thinkingConfig as Record<string, unknown> | undefined),
        },
      },
    } as FallbackCallOptions["providerOptions"],
  };
}

function isSubstantiveOutputPart(part: unknown): boolean {
  if (typeof part !== "object" || part === null) {
    return false;
  }
  const type = (part as { type?: unknown }).type;
  return (
    type === "text-delta" ||
    type === "tool-call" ||
    type === "tool-input-start" ||
    type === "tool-input-delta" ||
    type === "reasoning-delta" ||
    type === "file"
  );
}

export interface FallbackLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
}

const defaultLogger: FallbackLogger = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(msg),
};

export interface ModelTurnWrapperOptions {
  models: InstalledLanguageModel[];
  logger?: FallbackLogger;
  onStepFailure?: (info: {
    step: number;
    modelId: string;
    errorClass: string;
    message: string;
    status: number | null;
    durationMs: number;
  }) => void;
}

/**
 * Wraps an ordered list of models for ONE chat turn.
 * Fallback runs ONLY on the first model request of the turn (before any output or tool call),
 * because Gemini 3+ thought signatures are tied to the exact model that generated them.
 * Once a model responds/emits output or a tool call happens, the rest of the turn stays pinned to it.
 */
export function createTurnFallbackModel({
  models,
  logger = defaultLogger,
  onStepFailure,
}: ModelTurnWrapperOptions): InstalledLanguageModel {
  if (models.length === 0) {
    throw new Error("At least one language model is required");
  }

  let selectedIndex: number | null = null;
  let stepCounter = 0;

  const primary = models[0];

  const wrapped = {
    specificationVersion: primary.specificationVersion,
    provider: primary.provider,
    get modelId() {
      return models[selectedIndex ?? 0].modelId;
    },
    get supportedUrls() {
      return models[selectedIndex ?? 0].supportedUrls;
    },

    async doGenerate(options: FallbackCallOptions) {
      const step = ++stepCounter;
      const canFallback = step === 1 && selectedIndex === null;
      const indices = canFallback
        ? models.map((_, idx) => idx)
        : [selectedIndex ?? 0];

      let lastError: unknown;
      for (let pos = 0; pos < indices.length; pos++) {
        const idx = indices[pos];
        const candidate = models[idx];
        const startMs = Date.now();
        try {
          const callOptions = applyThinkingOption(candidate.modelId, options);
          const result = await candidate.doGenerate(callOptions);
          selectedIndex = idx;
          logger.info(
            `[chat] step=${step} model=${candidate.modelId} durationMs=${Date.now() - startMs} status=ok`,
          );
          return result;
        } catch (error) {
          const durationMs = Date.now() - startMs;
          const meta = getErrorMeta(error);
          lastError = error;
          onStepFailure?.({
            step,
            modelId: candidate.modelId,
            ...meta,
            durationMs,
          });
          logger.warn(
            `[chat] step=${step} model=${candidate.modelId} failed durationMs=${durationMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
          );
          const hasNext = pos < indices.length - 1;
          if (!canFallback || !hasNext || !isFallbackableModelError(error)) {
            throw error;
          }
        }
      }

      throw lastError;
    },

    async doStream(options: FallbackCallOptions) {
      const step = ++stepCounter;
      const canFallback = step === 1 && selectedIndex === null;
      const indices = canFallback
        ? models.map((_, idx) => idx)
        : [selectedIndex ?? 0];

      let lastError: unknown;
      for (let pos = 0; pos < indices.length; pos++) {
        const idx = indices[pos];
        const candidate = models[idx];
        const startMs = Date.now();
        const hasNext = pos < indices.length - 1;

        try {
          const callOptions = applyThinkingOption(candidate.modelId, options);
          const streamResult = await candidate.doStream(callOptions);

          // Peek until the first substantive output chunk or stream error so we never switch mid-reply.
          const reader = streamResult.stream.getReader();
          const buffered: unknown[] = [];
          let emittedOutput = false;
          let streamErroredBeforeOutput = false;
          let earlyStreamError: unknown = null;

          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              break;
            }
            if (
              typeof value === "object" &&
              value !== null &&
              (value as { type?: unknown }).type === "error"
            ) {
              const errVal = (value as { error?: unknown }).error;
              if (!emittedOutput && canFallback && hasNext && isFallbackableModelError(errVal)) {
                streamErroredBeforeOutput = true;
                earlyStreamError = errVal;
                await reader.cancel().catch(() => undefined);
                break;
              }
              buffered.push(value);
              break;
            }

            buffered.push(value);
            if (isSubstantiveOutputPart(value)) {
              emittedOutput = true;
              break;
            }
          }

          if (streamErroredBeforeOutput) {
            const durationMs = Date.now() - startMs;
            const meta = getErrorMeta(earlyStreamError);
            lastError = earlyStreamError;
            onStepFailure?.({
              step,
              modelId: candidate.modelId,
              ...meta,
              durationMs,
            });
            logger.warn(
              `[chat] step=${step} model=${candidate.modelId} failed-before-output durationMs=${durationMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
            );
            continue;
          }

          selectedIndex = idx;

          const outStream = new ReadableStream({
            async start(controller) {
              for (const chunk of buffered) {
                controller.enqueue(chunk);
              }
              try {
                while (true) {
                  const { value, done } = await reader.read();
                  if (done) break;
                  if (
                    typeof value === "object" &&
                    value !== null &&
                    (value as { type?: unknown }).type === "error"
                  ) {
                    const meta = getErrorMeta((value as { error?: unknown }).error);
                    onStepFailure?.({
                      step,
                      modelId: candidate.modelId,
                      ...meta,
                      durationMs: Date.now() - startMs,
                    });
                    logger.warn(
                      `[chat] step=${step} model=${candidate.modelId} stream-error durationMs=${Date.now() - startMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
                    );
                  }
                  controller.enqueue(value);
                }
                logger.info(
                  `[chat] step=${step} model=${candidate.modelId} durationMs=${Date.now() - startMs} status=ok`,
                );
                controller.close();
              } catch (streamErr) {
                const meta = getErrorMeta(streamErr);
                onStepFailure?.({
                  step,
                  modelId: candidate.modelId,
                  ...meta,
                  durationMs: Date.now() - startMs,
                });
                logger.warn(
                  `[chat] step=${step} model=${candidate.modelId} stream-throw durationMs=${Date.now() - startMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
                );
                controller.error(streamErr);
              }
            },
            cancel(reason) {
              return reader.cancel(reason);
            },
          });

          return {
            ...streamResult,
            stream: outStream,
          };
        } catch (error) {
          const durationMs = Date.now() - startMs;
          const meta = getErrorMeta(error);
          lastError = error;
          onStepFailure?.({
            step,
            modelId: candidate.modelId,
            ...meta,
            durationMs,
          });
          logger.warn(
            `[chat] step=${step} model=${candidate.modelId} failed durationMs=${durationMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
          );
          if (!canFallback || !hasNext || !isFallbackableModelError(error)) {
            throw error;
          }
        }
      }

      throw lastError;
    },
  };

  return wrapped as unknown as InstalledLanguageModel;
}
