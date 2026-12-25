import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createMCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  buildAmbiguousReply,
  isAlreadyAskedAmbiguity,
  isAmbiguousRequest,
} from "./ambiguity";
import { getBackendBaseUrl } from "./backend";
import { buildGenieSystemPrompt } from "./chat-prompt";
import { now as clockNow } from "./clock";
import {
  checkPlaceOrderGate,
  type GateMessageLike,
  type PlaceOrderArgs,
} from "./confirmation-gate";
import {
  extractSearchCandidates,
  findExactAddMatch,
  isBillRequest,
  parseExplicitAdd,
  type ExactAddMatchResult,
  type ParsedExplicitAdd,
  type SearchCandidateDish,
} from "./deterministic-intents";
import { buildFallbackReply, type ToolOutcome } from "./fallback-reply";
import {
  buildIntentMappedArgs,
  resolveVagueIntent,
} from "./intent-map";
import { detectLanguageMode, type LanguageMode } from "./language-mode";
import {
  createTurnFallbackModel,
  getErrorMeta,
  isFallbackableModelError,
  parseFallbackModels,
  type InstalledLanguageModel,
} from "./model-fallback";
import {
  createDishCatalogTracker,
  detectRequestedDietFromText,
} from "./present-dishes";
import {
  buildNoMatchSearchResult,
  buildNoQArgs,
  buildRelaxedSearchResult,
  buildSearchLimitResult,
  createSearchTurnController,
  extractNoMatchAlternatives,
  getMaxPriceFromArgs,
  getQueryFromArgs,
  hasDishTierMatch,
  stripMaxPrice,
} from "./search-relax";
import { getSessionTokenFromRequest } from "./session";
import { createDuplicateToolGuard } from "./tool-dedup";
import { trimToolResult } from "./trim-tool-result";

export const MAX_CHAT_STEPS = 6;
export const BUSY_ERROR_MESSAGE =
  "Genie is busy right now. Please try again in a moment.";
export const TIMEOUT_ERROR_MESSAGE = "The request timed out. Please try again.";
export const BACKEND_WAKING_MESSAGE =
  "The ordering server is waking up or temporarily unavailable. Please try again in a moment.";
export const GENERIC_CHAT_ERROR_MESSAGE =
  "Something went wrong while talking to Genie. Please try again.";

function cleanErrorJson(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function getLatestUserText(messages: readonly GateMessageLike[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    if (Array.isArray(msg.parts)) {
      const text = msg.parts
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text as string)
        .join(" ")
        .trim();
      if (text) return text;
    }
    if (typeof msg.content === "string" && msg.content.trim()) {
      return msg.content.trim();
    }
  }
  return "";
}

export function isRateLimitError(error: unknown): boolean {
  if (isFallbackableModelError(error)) {
    return true;
  }
  return (
    typeof error === "string" &&
    /\b429\b|\b500\b|\b503\b|rate limit|quota|resource_exhausted|overloaded|unavailable/i.test(error)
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

export interface WrapToolsOptions {
  rawTools: Record<string, unknown>;
  messages: readonly GateMessageLike[];
  toolOutcomes?: ToolOutcome[];
  explicitAdd?: ParsedExplicitAdd | null;
  logger?: Pick<Console, "log" | "warn">;
}

export interface WrappedToolsResult {
  tools: Record<string, unknown>;
  getSearchCount: () => number;
  hasRelaxedSearchUsed: () => boolean;
  getForcedAddMatch: () => ExactAddMatchResult | null;
  hasSearchRun: () => boolean;
  hasAddRun: () => boolean;
  prepareForcedAdd: () => { dish_id: string; quantity: number } | null;
}

export function wrapToolsWithGateAndTrimmer({
  rawTools,
  messages,
  toolOutcomes = [],
  explicitAdd = null,
  logger = console,
}: WrapToolsOptions): WrappedToolsResult {
  const wrapped: Record<string, unknown> = {};
  const dedupGuard = createDuplicateToolGuard();
  const searchController = createSearchTurnController();
  let intentSearchUsed = false;
  const requestedDiet = detectRequestedDietFromText(getLatestUserText(messages));
  const catalog = createDishCatalogTracker(requestedDiet);
  const turnSearchCandidates: SearchCandidateDish[] = [];
  let searchRanThisTurn = false;
  let addRanThisTurn = false;
  let pendingForcedAdd: { dish_id: string; quantity: number } | null = null;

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
      let effectiveArgs: unknown = args;

      // Scoped strictly to the explicit-add path: never affect adds from earlier turn cards.
      if (toolName === "add_to_cart" && explicitAdd !== null) {
        if (!searchRanThisTurn) {
          const blocked = {
            error: {
              code: "SEARCH_REQUIRED",
              message: "Search for the requested dish first before adding it.",
              next_step: "Call search_restaurants first, then retry add_to_cart only on an exact match.",
            },
          };
          logger.log(
            `[chat] tool=add_to_cart status=blocked code=SEARCH_REQUIRED durationMs=${Date.now() - startMs}`,
          );
          toolOutcomes.push({ toolName, args, result: blocked });
          return blocked;
        }

        const match = pendingForcedAdd
          ? {
              kind: "match" as const,
              dish_id: pendingForcedAdd.dish_id,
              quantity: pendingForcedAdd.quantity,
              dish_name: explicitAdd.dishName,
              restaurant_name: explicitAdd.restaurantName ?? "",
            }
          : findExactAddMatch(explicitAdd, turnSearchCandidates);

        if (match.kind !== "match") {
          const blocked = {
            error: {
              code: "EXACT_MATCH_REQUIRED",
              message: match.message,
              next_step: "Do not add anything. Explain to the user which part was not found or ask which option they want.",
            },
          };
          logger.log(
            `[chat] tool=add_to_cart status=blocked code=EXACT_MATCH_REQUIRED kind=${match.kind} durationMs=${Date.now() - startMs}`,
          );
          toolOutcomes.push({ toolName, args, result: blocked });
          return blocked;
        }

        // Verify matched dish came from this turn's search results and override model arguments.
        const inThisTurn = turnSearchCandidates.some((c) => c.dish_id === match.dish_id);
        if (!inThisTurn) {
          const blocked = {
            error: {
              code: "DISH_NOT_IN_SEARCH",
              message: "The dish must come from this turn's search results.",
              next_step: "Call search_restaurants and only add an exact match from its results.",
            },
          };
          logger.log(
            `[chat] tool=add_to_cart status=blocked code=DISH_NOT_IN_SEARCH durationMs=${Date.now() - startMs}`,
          );
          toolOutcomes.push({ toolName, args, result: blocked });
          return blocked;
        }

        effectiveArgs = {
          dish_id: match.dish_id,
          quantity: match.quantity,
          mode: "add",
        };
        pendingForcedAdd = null;
        addRanThisTurn = true;
        logger.log(
          `[chat] tool=add_to_cart status=forced-args-override dish=${match.dish_id} qty=${match.quantity}`,
        );
      }

      const dupCheck = dedupGuard.check(toolName, effectiveArgs);
      if (dupCheck.hit) {
        logger.log(
          `[chat] tool=${toolName} status=deduped searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - startMs}`,
        );
        if (toolName === "search_restaurants") {
          searchRanThisTurn = true;
          turnSearchCandidates.push(...extractSearchCandidates(dupCheck.result));
        }
        catalog.recordToolResult(toolName, dupCheck.result);
        toolOutcomes.push({ toolName, args: effectiveArgs, result: dupCheck.result });
        return dupCheck.result;
      }

      if (toolName === "search_restaurants" && !searchController.canCallSearch()) {
        const limitResult = buildSearchLimitResult();
        logger.log(
          `[chat] tool=${toolName} status=search-limit-reached searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - startMs}`,
        );
        toolOutcomes.push({ toolName, args: effectiveArgs, result: limitResult });
        return limitResult;
      }

      if (toolName === "place_order") {
        const decision = checkPlaceOrderGate({
          messages,
          args: (typeof effectiveArgs === "object" && effectiveArgs !== null
            ? effectiveArgs
            : {}) as PlaceOrderArgs,
        });

        if (!decision.allowed) {
          logger.log(
            `[chat] tool=${toolName} status=blocked code=${decision.code} durationMs=${Date.now() - startMs}`,
          );
          const blocked = {
            error: {
              code: decision.code,
              message: decision.message,
              next_step:
                "Show the order preview (and any high-value or allergen warnings) and wait for the user's explicit yes.",
            },
          };
          toolOutcomes.push({ toolName, args: effectiveArgs, result: blocked });
          return blocked;
        }
      }

      try {
        if (toolName === "search_restaurants") {
          searchController.recordSearchCall();
        }

        const rawResult = await (
          originalExecute as (a: unknown, o: unknown) => Promise<unknown>
        )(effectiveArgs, options);
        const trimmed = trimToolResult(toolName, rawResult);
        const isErr =
          typeof trimmed === "object" &&
          trimmed !== null &&
          "error" in (trimmed as Record<string, unknown>);

        if (toolName === "search_restaurants" && !isErr) {
          searchRanThisTurn = true;
          turnSearchCandidates.push(...extractSearchCandidates(trimmed));
        }
        if (toolName === "add_to_cart") {
          addRanThisTurn = true;
        }

        if (!isErr) {
          dedupGuard.onToolExecuted(toolName);
          // Cache strictly under the original arguments (never cache a relaxed/no-match result here).
          dedupGuard.record(toolName, effectiveArgs, trimmed);
        }

        if (toolName === "search_restaurants" && !isErr) {
          const query = getQueryFromArgs(args);
          const maxPrice = getMaxPriceFromArgs(args);
          let foundDishMatch = hasDishTierMatch(trimmed);

          // Step A: Intent-mapped search (only when strict search had a q and NO dish match,
          // at most once per turn, using exact whole-phrase match from real dataset cuisines).
          if (query && !foundDishMatch && !intentSearchUsed) {
            const intent = resolveVagueIntent(query);
            if (intent) {
              const intentArgs = buildIntentMappedArgs(args, intent);
              const intentStartMs = Date.now();
              const intentDup = dedupGuard.check("search_restaurants", intentArgs);

              let mappedTrimmed: unknown = null;
              let mappedOk = false;

              if (intentDup.hit) {
                mappedTrimmed = intentDup.result;
                mappedOk = true;
                intentSearchUsed = true;
                logger.log(
                  `[chat] tool=search_restaurants status=intent-deduped intent=${intent.cuisine} searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - intentStartMs}`,
                );
              } else if (searchController.canCallSearch()) {
                intentSearchUsed = true;
                const nextCount = searchController.recordSearchCall();
                try {
                  const mappedRaw = await (
                    originalExecute as (a: unknown, o: unknown) => Promise<unknown>
                  )(intentArgs, options);
                  const cleaned = trimToolResult("search_restaurants", mappedRaw);
                  const mappedIsErr =
                    typeof cleaned === "object" &&
                    cleaned !== null &&
                    "error" in (cleaned as Record<string, unknown>);
                  if (!mappedIsErr) {
                    // Cache separately under the intent-mapped cuisine args (never under original q).
                    dedupGuard.record("search_restaurants", intentArgs, cleaned);
                    mappedTrimmed = cleaned;
                    mappedOk = true;
                  }
                  logger.log(
                    `[chat] tool=search_restaurants status=${mappedIsErr ? "intent-error" : "intent-mapped"} intent=${intent.cuisine} searchCount=${nextCount} durationMs=${Date.now() - intentStartMs}`,
                  );
                } catch (intentError) {
                  const meta = getErrorMeta(intentError);
                  logger.warn(
                    `[chat] tool=search_restaurants status=intent-exception intent=${intent.cuisine} searchCount=${nextCount} durationMs=${Date.now() - intentStartMs} class=${meta.errorClass} message=${meta.message}`,
                  );
                }
              }

              if (mappedOk && mappedTrimmed && typeof mappedTrimmed === "object") {
                const mappedRec = mappedTrimmed as Record<string, unknown>;
                const mappedItems = Array.isArray(mappedRec.results) ? mappedRec.results : [];
                if (mappedItems.length > 0) {
                  const intentResult = {
                    ...mappedRec,
                    intent_mapped: true,
                    intent_label: intent.label,
                    intent_cuisine: intent.cuisine,
                    intent_heading: intent.heading,
                    original_query: query,
                    note: `intent_mapped: true — Nothing matched the exact word "${query}". These are the closest real ${intent.label} options; do not claim they match the exact word.`,
                  };
                  catalog.recordToolResult(toolName, intentResult);
                  logger.log(
                    `[chat] tool=${toolName} status=ok-intent intent=${intent.cuisine} count=${mappedItems.length} searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - startMs}`,
                  );
                  toolOutcomes.push({ toolName, args, result: intentResult });
                  return intentResult;
                }
              }
            }
          }

          // Step B: Relaxed price search (only if maxPrice was given and still no dish match,
          // at most once per turn, inside the 3-search cap).
          if (maxPrice !== null && !foundDishMatch && searchController.canRelax()) {
            const relaxedArgs = stripMaxPrice(args);
            const relaxedStartMs = Date.now();
            const relaxedDup = dedupGuard.check("search_restaurants", relaxedArgs);

            let secondTrimmed: unknown = null;
            let relaxedOk = false;

            if (relaxedDup.hit) {
              secondTrimmed = relaxedDup.result;
              relaxedOk = true;
              logger.log(
                `[chat] tool=search_restaurants status=relaxed-deduped searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - relaxedStartMs}`,
              );
            } else if (searchController.canCallSearch()) {
              searchController.markRelaxedUsed();
              const nextCount = searchController.recordSearchCall();
              try {
                const secondRaw = await (
                  originalExecute as (a: unknown, o: unknown) => Promise<unknown>
                )(relaxedArgs, options);
                secondTrimmed = trimToolResult("search_restaurants", secondRaw);
                const secondIsErr =
                  typeof secondTrimmed === "object" &&
                  secondTrimmed !== null &&
                  "error" in (secondTrimmed as Record<string, unknown>);
                if (!secondIsErr) {
                  // Cache separately under the relaxed arguments (without maxPrice).
                  dedupGuard.record("search_restaurants", relaxedArgs, secondTrimmed);
                  relaxedOk = true;
                }
                logger.log(
                  `[chat] tool=search_restaurants status=${secondIsErr ? "relaxed-error" : "relaxed"} searchCount=${nextCount} durationMs=${Date.now() - relaxedStartMs}`,
                );
              } catch (relaxError) {
                const meta = getErrorMeta(relaxError);
                logger.warn(
                  `[chat] tool=search_restaurants status=relaxed-exception searchCount=${nextCount} durationMs=${Date.now() - relaxedStartMs} class=${meta.errorClass} message=${meta.message}`,
                );
              }
            }

            if (relaxedOk && secondTrimmed) {
              searchController.markRelaxedUsed();
              const relaxedResult = buildRelaxedSearchResult(args, maxPrice, secondTrimmed);
              if (relaxedResult) {
                foundDishMatch = true;
                catalog.recordToolResult(toolName, relaxedResult);
                logger.log(
                  `[chat] tool=${toolName} status=ok-relaxed searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - startMs}`,
                );
                toolOutcomes.push({ toolName, args, result: relaxedResult });
                return relaxedResult;
              }
            }
          }

          // Step C: Unmatched q (no dish match even after optional intent mapping & price relaxation).
          // Run plain no-q search only if cap still has room; mark related_alternatives false so
          // unrelated dishes are never presented as alternatives to the unmatched request.
          if (query && !foundDishMatch) {
            const noQArgs = buildNoQArgs(args);
            const noQDup = dedupGuard.check("search_restaurants", noQArgs);
            let noQTrimmed: unknown = null;

            if (noQDup.hit) {
              noQTrimmed = noQDup.result;
              logger.log(
                `[chat] tool=search_restaurants status=no-q-alternatives-deduped searchCount=${searchController.getSearchCount()}`,
              );
            } else if (searchController.canCallSearch()) {
              const noQStartMs = Date.now();
              const nextCount = searchController.recordSearchCall();
              try {
                const noQRaw = await (
                  originalExecute as (a: unknown, o: unknown) => Promise<unknown>
                )(noQArgs, options);
                const cleaned = trimToolResult("search_restaurants", noQRaw);
                const noQIsErr =
                  typeof cleaned === "object" &&
                  cleaned !== null &&
                  "error" in (cleaned as Record<string, unknown>);
                if (!noQIsErr) {
                  dedupGuard.record("search_restaurants", noQArgs, cleaned);
                  noQTrimmed = cleaned;
                }
                logger.log(
                  `[chat] tool=search_restaurants status=${noQIsErr ? "no-q-alternatives-error" : "no-q-alternatives"} searchCount=${nextCount} durationMs=${Date.now() - noQStartMs}`,
                );
              } catch (altError) {
                const meta = getErrorMeta(altError);
                logger.warn(
                  `[chat] tool=search_restaurants status=no-q-alternatives-exception searchCount=${nextCount} durationMs=${Date.now() - noQStartMs} class=${meta.errorClass} message=${meta.message}`,
                  );
              }
            }

            const alternatives = noQTrimmed ? extractNoMatchAlternatives(noQTrimmed, 3) : [];
            const noMatchResult = {
              ...buildNoMatchSearchResult(args, trimmed, alternatives),
              related_alternatives: false,
            };
            logger.log(
              `[chat] tool=${toolName} status=no-match alternatives=${alternatives.length} searchCount=${searchController.getSearchCount()} durationMs=${Date.now() - startMs}`,
            );
            toolOutcomes.push({ toolName, args, result: noMatchResult });
            return noMatchResult;
          }
        }

        if (!isErr) {
          catalog.recordToolResult(toolName, trimmed);
        }

        logger.log(
          `[chat] tool=${toolName} status=${isErr ? "blocked" : "ok"}${toolName === "search_restaurants" ? ` searchCount=${searchController.getSearchCount()}` : ""} durationMs=${Date.now() - startMs}`,
        );
        toolOutcomes.push({ toolName, args, result: trimmed });
        return trimmed;
      } catch (error) {
        const meta = getErrorMeta(error);
        logger.warn(
          `[chat] tool=${toolName} status=error durationMs=${Date.now() - startMs} class=${meta.errorClass} statusCode=${meta.status ?? "none"} message=${meta.message}`,
        );
        const failed = {
          error: {
            code: "TOOL_ERROR",
            message: "The tool call could not be completed.",
            next_step: "Please try again shortly.",
          },
        };
        toolOutcomes.push({ toolName, args, result: failed });
        return failed;
      }
    };

    wrapped[toolName] = nextTool;
  }

  // Genie-only local tool (NOT an MCP tool): lets the model pick exact dish cards to display.
  wrapped.present_dishes = tool({
    description:
      "Select up to 6 dish IDs from search_restaurants or get_menu results returned in THIS turn to display as dish cards in the UI. Call at most once per answer, after data tools.",
    inputSchema: z.object({
      dish_ids: z.array(z.string()).min(1).max(6),
      heading: z.string().optional(),
    }),
    execute: async (input) => {
      const startMs = Date.now();
      const result = catalog.present({
        dish_ids: input.dish_ids,
        heading: input.heading,
      });
      logger.log(
        `[chat] tool=present_dishes status=${result.already_presented ? "already-presented" : "ok"} count=${result.count} dropped=${result.dropped_ids?.length ?? 0} durationMs=${Date.now() - startMs}`,
      );
      toolOutcomes.push({ toolName: "present_dishes", args: input, result });
      return result;
    },
  });

  return {
    tools: wrapped,
    getSearchCount: () => searchController.getSearchCount(),
    hasRelaxedSearchUsed: () => searchController.hasRelaxedUsed(),
    getForcedAddMatch: () =>
      explicitAdd !== null && searchRanThisTurn
        ? findExactAddMatch(explicitAdd, turnSearchCandidates)
        : null,
    hasSearchRun: () => searchRanThisTurn,
    hasAddRun: () => addRanThisTurn,
    prepareForcedAdd: () => {
      if (explicitAdd === null || !searchRanThisTurn || addRanThisTurn) {
        return null;
      }
      const match = findExactAddMatch(explicitAdd, turnSearchCandidates);
      if (match.kind === "match") {
        pendingForcedAdd = { dish_id: match.dish_id, quantity: match.quantity };
        return pendingForcedAdd;
      }
      return null;
    },
  };
}

export interface GuaranteedReplyStreamOptions {
  sourceStream: ReadableStream<UIMessageChunk>;
  toolOutcomes: readonly ToolOutcome[];
  languageMode: LanguageMode;
  userCity?: string;
  onFallbackUsed?: (reason: string, text: string) => void;
  onPartialStreamRecovered?: (reason: string) => void;
}

/**
 * Passes every chunk from `sourceStream` through in real time.
 * - If the stream finishes with tool results but zero usable assistant text,
 *   injects exactly one deterministic text block right before `finish`.
 * - If a model error happens AFTER tools already ran in this turn, suppresses
 *   the error chunk, emits the deterministic reply (only if no usable text was
 *   already shown), and finishes cleanly so dish cards stay on screen.
 * - If a model error happens AFTER partial text already streamed (even without
 *   tools), keeps the partial text and finishes cleanly without showing an error.
 */
export function pipeWithGuaranteedFallbackReply({
  sourceStream,
  toolOutcomes,
  languageMode,
  userCity,
  onFallbackUsed,
  onPartialStreamRecovered,
}: GuaranteedReplyStreamOptions): ReadableStream<UIMessageChunk> {
  return createUIMessageStream({
    execute: async ({ writer }) => {
      const reader = sourceStream.getReader();
      let hasAssistantText = false;
      let fallbackEmitted = false;
      let sawError = false;
      let sawFinish = false;
      let closedAfterRecoveredError = false;
      let openTextId: string | null = null;

      const emitFallbackIfNeeded = (reason: string) => {
        if (fallbackEmitted || hasAssistantText || toolOutcomes.length === 0) {
          return;
        }
        const fallbackText = buildFallbackReply(toolOutcomes, languageMode, userCity);
        const fallbackId = `fallback-${Date.now()}`;
        writer.write({ type: "text-start", id: fallbackId });
        writer.write({ type: "text-delta", id: fallbackId, delta: fallbackText });
        writer.write({ type: "text-end", id: fallbackId });
        fallbackEmitted = true;
        onFallbackUsed?.(reason, fallbackText);
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }

          if (value.type === "text-start") {
            openTextId = value.id;
          } else if (value.type === "text-end" && openTextId === value.id) {
            openTextId = null;
          }

          if (value.type === "text-delta" && value.delta.trim().length > 0) {
            hasAssistantText = true;
          }

          if (value.type === "error") {
            // If tools already ran or usable partial text was already streamed,
            // recover cleanly instead of showing a busy/unavailable error.
            if (toolOutcomes.length > 0 || hasAssistantText) {
              if (openTextId !== null) {
                writer.write({ type: "text-end", id: openTextId });
                openTextId = null;
              }
              if (!hasAssistantText) {
                emitFallbackIfNeeded("model-unavailable");
              } else {
                onPartialStreamRecovered?.("model-unavailable");
              }
              sawFinish = true;
              closedAfterRecoveredError = true;
              writer.write({ type: "finish", finishReason: "stop" });
              await reader.cancel().catch(() => undefined);
              break;
            }
            sawError = true;
          }

          if (value.type === "finish") {
            sawFinish = true;
            if (!sawError) {
              emitFallbackIfNeeded(value.finishReason ?? "finish");
            }
          }

          writer.write(value);
        }

        if (!sawFinish && !sawError && !closedAfterRecoveredError) {
          emitFallbackIfNeeded("eof");
        }
      } finally {
        reader.releaseLock();
      }
    },
  });
}

export interface ChatStreamUsageMetadata {
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  modelSteps?: number;
}

export function extractFinishMetadata(
  part: {
    type: string;
    totalUsage?: {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
    };
  },
  modelSteps: number,
): ChatStreamUsageMetadata | undefined {
  if (part.type !== "finish") {
    return undefined;
  }
  const usage = part.totalUsage;
  const hasUsage =
    usage &&
    (typeof usage.inputTokens === "number" ||
      typeof usage.outputTokens === "number" ||
      typeof usage.totalTokens === "number");
  return {
    ...(hasUsage
      ? {
          usage: {
            ...(typeof usage.inputTokens === "number" ? { inputTokens: usage.inputTokens } : {}),
            ...(typeof usage.outputTokens === "number" ? { outputTokens: usage.outputTokens } : {}),
            ...(typeof usage.totalTokens === "number" ? { totalTokens: usage.totalTokens } : {}),
          },
        }
      : {}),
    modelSteps,
  };
}

export interface ChatMcpClientLike {
  tools(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface ChatHandlerDeps {
  backendUrl?: string;
  geminiModel?: string;
  geminiFallbackModels?: string;
  geminiApiKey?: string;
  retryDelaysMs?: readonly number[];
  retryBudgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  createMcpClient?: (args: { url: string; token: string }) => Promise<ChatMcpClientLike>;
  createModels?: (args: {
    modelNames: string[];
    apiKey: string;
  }) => InstalledLanguageModel[];
  logger?: Pick<Console, "log" | "warn" | "error">;
}

export async function handleChatRequest(
  request: Request,
  deps: ChatHandlerDeps = {},
): Promise<Response> {
  const logger = deps.logger ?? console;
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

  let body: { messages?: unknown; userCity?: unknown };
  try {
    body = (await request.json()) as { messages?: unknown; userCity?: unknown };
  } catch {
    return cleanErrorJson(400, "INVALID_REQUEST", "Invalid chat request body.");
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return cleanErrorJson(400, "INVALID_REQUEST", "Provide at least one chat message.");
  }

  // Display-only city label (never used for backend search or safety rules).
  const userCity =
    typeof body.userCity === "string" && body.userCity.trim()
      ? body.userCity.trim().slice(0, 80)
      : undefined;

  const uiMessages = body.messages as UIMessage[];
  const gateMessages = uiMessages as unknown as GateMessageLike[];
  const latestUserIndex = (() => {
    for (let i = gateMessages.length - 1; i >= 0; i--) {
      if (gateMessages[i].role === "user") return i;
    }
    return -1;
  })();
  const priorHistory =
    latestUserIndex > 0 ? gateMessages.slice(0, latestUserIndex) : [];
  const latestUserText = getLatestUserText(gateMessages);
  const languageMode = detectLanguageMode(gateMessages);
  const requestStartMs = Date.now();

  // Deterministic ambiguity short-circuit: skip MCP tools and the Gemini model call.
  if (isAmbiguousRequest(latestUserText, priorHistory)) {
    const replyText = buildAmbiguousReply(languageMode);
    logger.log(
      `[chat] ambiguity-shortcircuit=true lang=${languageMode} totalMs=${Date.now() - requestStartMs}`,
    );
    const stream = createUIMessageStream({
      execute: ({ writer }) => {
        const textId = `ambiguity-${Date.now()}`;
        writer.write({ type: "text-start", id: textId });
        writer.write({ type: "text-delta", id: textId, delta: replyText });
        writer.write({ type: "text-end", id: textId });
        writer.write({
          type: "finish",
          finishReason: "stop",
          messageMetadata: {
            modelSteps: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          },
        });
      },
    });
    return createUIMessageStreamResponse({ stream });
  }

  const alreadyAskedAmbiguity = isAlreadyAskedAmbiguity(priorHistory);
  const systemPrompt = buildGenieSystemPrompt(languageMode, clockNow(), userCity, {
    alreadyAskedAmbiguity,
  });

  const modelNames = parseFallbackModels(
    primaryModelName,
    deps.geminiFallbackModels ?? process.env.GEMINI_FALLBACK_MODELS,
  );
  const toolOutcomes: ToolOutcome[] = [];

  let mcpClient: ChatMcpClientLike | undefined;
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
    mcpClient = deps.createMcpClient
      ? await deps.createMcpClient({ url: `${backendUrl}/mcp`, token })
      : ((await createMCPClient({
          transport: {
            type: "http",
            url: `${backendUrl}/mcp`,
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        })) as unknown as ChatMcpClientLike);

    const rawTools = await mcpClient.tools();
    const billRequest = isBillRequest(latestUserText);
    const explicitAdd = billRequest ? null : parseExplicitAdd(latestUserText);
    const wrappedResult = wrapToolsWithGateAndTrimmer({
      rawTools,
      messages: uiMessages as unknown as GateMessageLike[],
      toolOutcomes,
      explicitAdd,
      logger,
    });

    const modelMessages = await convertToModelMessages(uiMessages);
    const models = deps.createModels
      ? deps.createModels({ modelNames, apiKey })
      : (() => {
          const googleProvider = createGoogleGenerativeAI({ apiKey });
          return modelNames.map((name) => googleProvider(name) as unknown as InstalledLanguageModel);
        })();
    const turnModel = createTurnFallbackModel({
      models,
      retryDelaysMs: deps.retryDelaysMs,
      retryBudgetMs: deps.retryBudgetMs,
      now: deps.now,
      sleep: deps.sleep,
      random: deps.random,
      logger: {
        info: (msg) => logger.log(msg),
        warn: (msg) => logger.warn(msg),
      },
    });

    const result = streamText({
      model: turnModel as unknown as LanguageModel,
      system: systemPrompt,
      messages: modelMessages,
      tools: wrappedResult.tools as Parameters<typeof streamText>[0]["tools"],
      stopWhen: stepCountIs(MAX_CHAT_STEPS),
      prepareStep: ({ stepNumber }) => {
        if (billRequest && stepNumber === 0 && "preview_order" in wrappedResult.tools) {
          logger.log("[chat] prepareStep=force-preview_order step=0");
          return { toolChoice: { type: "tool" as const, toolName: "preview_order" } };
        }
        if (
          explicitAdd !== null &&
          stepNumber > 0 &&
          wrappedResult.hasSearchRun() &&
          !wrappedResult.hasAddRun() &&
          "add_to_cart" in wrappedResult.tools
        ) {
          const match = wrappedResult.prepareForcedAdd();
          if (match) {
            logger.log(
              `[chat] prepareStep=force-add_to_cart step=${stepNumber} dish=${match.dish_id} qty=${match.quantity}`,
            );
            return { toolChoice: { type: "tool" as const, toolName: "add_to_cart" } };
          }
        }
        return undefined;
      },
      // Fallback handles candidate model switching before output without repeating completed tool calls.
      maxRetries: 0,
      onFinish: async (event) => {
        logger.log(
          `[chat] finished lang=${languageMode} model=${turnModel.modelId} steps=${event.steps.length} maxSteps=${MAX_CHAT_STEPS} searchCount=${wrappedResult.getSearchCount()} relaxed=${wrappedResult.hasRelaxedSearchUsed()} totalMs=${Date.now() - requestStartMs}`,
        );
        await closeClient();
      },
      onAbort: async () => {
        logger.warn(
          `[chat] aborted searchCount=${wrappedResult.getSearchCount()} totalMs=${Date.now() - requestStartMs}`,
        );
        await closeClient();
      },
      onError: async (event) => {
        const meta = getErrorMeta(event.error);
        logger.error(
          `[chat] stream-error model=${turnModel.modelId} searchCount=${wrappedResult.getSearchCount()} totalMs=${Date.now() - requestStartMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
        );
        await closeClient();
      },
    });

    let modelSteps = 0;
    const sourceStream = result.toUIMessageStream({
      messageMetadata: ({ part }) => {
        if (part.type === "start-step") {
          modelSteps += 1;
          return undefined;
        }
        return extractFinishMetadata(
          part as {
            type: string;
            totalUsage?: {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
            };
          },
          modelSteps,
        );
      },
      onError: (error) => {
        const meta = getErrorMeta(error);
        logger.error(
          `[chat] response-error model=${turnModel.modelId} searchCount=${wrappedResult.getSearchCount()} totalMs=${Date.now() - requestStartMs} class=${meta.errorClass} status=${meta.status ?? "none"} message=${meta.message}`,
        );
        return getSafeStreamErrorMessage(error);
      },
    });

    const guaranteedStream = pipeWithGuaranteedFallbackReply({
      sourceStream,
      toolOutcomes,
      languageMode,
      userCity,
      onFallbackUsed: (reason) => {
        logger.log(
          `[chat] fallback-reply=used reason=${reason} lang=${languageMode} toolCount=${toolOutcomes.length} searchCount=${wrappedResult.getSearchCount()} totalMs=${Date.now() - requestStartMs}`,
        );
      },
      onPartialStreamRecovered: (reason) => {
        logger.log(
          `[chat] partial-stream=kept reason=${reason} lang=${languageMode} toolCount=${toolOutcomes.length} searchCount=${wrappedResult.getSearchCount()} totalMs=${Date.now() - requestStartMs}`,
        );
      },
    });

    return createUIMessageStreamResponse({ stream: guaranteedStream });
  } catch (error) {
    await closeClient();
    const meta = getErrorMeta(error);
    logger.error(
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
