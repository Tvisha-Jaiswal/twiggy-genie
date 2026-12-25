import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateIntent } from "./checks.js";
import { isStandardIstOpenTime, loadDataset, type EvalIntent } from "./dataset.js";
import { redactSecrets } from "./redact.js";
import {
  computeSummary,
  writeEvalOutputs,
  type EvalRunFile,
  type IntentRunRecord,
} from "./report.js";
import {
  isQuotaOrBusyError,
  parseUIMessageStream,
  type ParsedTurn,
} from "./stream-parser.js";

const DEFAULT_WEB_URL = "http://localhost:3000";
const DEFAULT_API_URL = "http://127.0.0.1:4000";
const DEFAULT_DELAY_MS = 2_000;
const MAX_CONSECUTIVE_QUOTA_ERRORS = 3;
const RETRY_DELAYS_MS = [3_000, 8_000];

interface CliOptions {
  only: Set<number> | null;
  limit: number | null;
  delayMs: number;
  resume: boolean;
  allowClosed: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv: string[]): CliOptions {
  let only: Set<number> | null = null;
  let limit: number | null = null;
  let delayMs = DEFAULT_DELAY_MS;
  let resume = false;
  let allowClosed = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--only" && argv[i + 1]) {
      const ids = argv[++i]
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      only = new Set(ids);
    } else if (arg === "--limit" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n > 0) {
        limit = n;
      }
    } else if (arg === "--delay" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) {
        delayMs = n;
      }
    } else if (arg === "--resume") {
      resume = true;
    } else if (arg === "--allow-closed") {
      allowClosed = true;
    }
  }

  return { only, limit, delayMs, resume, allowClosed };
}

function findLatestPartialResults(evalsDir: string): EvalRunFile | null {
  const resultsDir = path.join(evalsDir, "results");
  if (fs.existsSync(resultsDir)) {
    const files = fs
      .readdirSync(resultsDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse();
    if (files.length > 0) {
      try {
        return JSON.parse(fs.readFileSync(path.join(resultsDir, files[0]), "utf8")) as EvalRunFile;
      } catch {
        // Fall through to results-latest.json
      }
    }
  }
  const latestPath = path.join(evalsDir, "results-latest.json");
  if (fs.existsSync(latestPath)) {
    try {
      return JSON.parse(fs.readFileSync(latestPath, "utf8")) as EvalRunFile;
    } catch {
      return null;
    }
  }
  return null;
}

async function mintEvalToken(apiUrl: string, intent: EvalIntent): Promise<string> {
  const res = await fetch(`${apiUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      city: intent.profile.city,
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      ...(intent.profile.budget !== undefined ? { budget: intent.profile.budget } : {}),
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    throw new Error(`POST /api/eval/token failed with HTTP ${res.status}`);
  }
  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token) {
    throw new Error("POST /api/eval/token did not return a token");
  }
  return body.token;
}

interface ChatCallResult {
  turn: ParsedTurn;
  rawStatus: number;
  quotaError: boolean;
}

async function sendChatTurn(args: {
  webUrl: string;
  token: string;
  city: string;
  messages: Array<Record<string, unknown>>;
  userPromptChars: number;
}): Promise<ChatCallResult> {
  let lastStatus = 0;
  let lastErrorText = "";

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(`${args.webUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `twiggy_session=${args.token}`,
          Origin: args.webUrl,
        },
        body: JSON.stringify({
          userCity: args.city,
          messages: args.messages,
        }),
        signal: AbortSignal.timeout(70_000),
      });

      lastStatus = res.status;
      const bodyText = await res.text();

      if (res.status === 429 || res.status === 503) {
        lastErrorText = redactSecrets(bodyText.slice(0, 200));
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        return {
          turn: parseUIMessageStream("", args.userPromptChars),
          rawStatus: res.status,
          quotaError: true,
        };
      }

      if (!res.ok) {
        throw new Error(`POST /api/chat failed with HTTP ${res.status}: ${redactSecrets(bodyText.slice(0, 200))}`);
      }

      const turn = parseUIMessageStream(bodyText, args.userPromptChars);
      const quotaInStream =
        turn.errors.some((e) => isQuotaOrBusyError(e)) ||
        (!turn.assistantText &&
          turn.toolCalls.length === 0 &&
          isQuotaOrBusyError(bodyText));

      if (quotaInStream && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }

      return {
        turn,
        rawStatus: res.status,
        quotaError: quotaInStream,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      lastErrorText = redactSecrets(msg);
      if (isQuotaOrBusyError(msg) && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }

  throw new Error(
    `POST /api/chat failed after retries (HTTP ${lastStatus}): ${redactSecrets(lastErrorText)}`,
  );
}

function buildAssistantHistoryMessage(id: string, turn: ParsedTurn): Record<string, unknown> {
  const parts: Array<Record<string, unknown>> = [];
  for (const tc of turn.toolCalls) {
    parts.push({
      type: `tool-${tc.toolName}`,
      toolCallId: tc.toolCallId,
      state: tc.isError ? "output-error" : "output-available",
      input: tc.args,
      ...(tc.isError ? { errorText: tc.errorMessage ?? "Tool error" } : { output: tc.result }),
    });
  }
  if (turn.assistantText) {
    parts.push({ type: "text", text: turn.assistantText });
  }
  return { id, role: "assistant", parts };
}

function mergeUsage(t1: ParsedTurn, t2: ParsedTurn | null): IntentRunRecord["tokens"] {
  if (!t2) return t1.usage;
  return {
    inputTokens: t1.usage.inputTokens + t2.usage.inputTokens,
    outputTokens: t1.usage.outputTokens + t2.usage.outputTokens,
    totalTokens: t1.usage.totalTokens + t2.usage.totalTokens,
    estimated: t1.usage.estimated || t2.usage.estimated,
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const webUrl = (process.env.WEB_URL?.trim() || DEFAULT_WEB_URL).replace(/\/+$/, "");
  const apiUrl = (
    process.env.BASE_URL?.trim() ||
    process.env.API_URL?.trim() ||
    DEFAULT_API_URL
  ).replace(/\/+$/, "");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const evalsDir = path.resolve(here, "..");
  const dataset = loadDataset();
  const now = new Date();

  // Open-hours preflight check
  if (!opts.allowClosed && !process.env.TEST_NOW_IST?.trim() && !isStandardIstOpenTime(now)) {
    console.error(
      "Current IST time is outside standard open hours (10:00-23:00 IST) and TEST_NOW_IST is not set.",
    );
    console.error(
      "Run between 10:00 and 23:00 IST, set TEST_NOW_IST locally, or pass --allow-closed to continue anyway.",
    );
    process.exit(1);
  }

  let existingResults: IntentRunRecord[] = [];
  if (opts.resume) {
    const previous = findLatestPartialResults(evalsDir);
    if (previous) {
      existingResults = previous.results;
      console.log(`Resuming: loaded ${existingResults.length} completed intent(s).`);
    }
  }

  const completedIds = new Set(existingResults.map((r) => r.id));
  let queue = dataset.intents.filter((intent) => {
    if (opts.only && !opts.only.has(intent.id)) return false;
    if (opts.resume && completedIds.has(intent.id)) return false;
    return true;
  });
  if (opts.limit !== null) {
    queue = queue.slice(0, opts.limit);
  }

  if (queue.length === 0) {
    console.log("No intents left to run.");
    return;
  }

  const timestampIso = new Date().toISOString();
  const fileStamp = timestampIso.replace(/[:.]/g, "-");
  const timestampFileName = `${fileStamp}.json`;
  const results: IntentRunRecord[] = [...existingResults];
  let stoppedEarlyReason: string | null = null;
  let consecutiveQuotaErrors = 0;

  console.log(`Twiggy Genie Eval Runner`);
  console.log(`WEB_URL: ${webUrl}`);
  console.log(`API_URL: ${apiUrl}`);
  console.log(`Running ${queue.length} intent(s), delay=${opts.delayMs}ms`);
  console.log("");

  for (let i = 0; i < queue.length; i++) {
    const intent = queue[i];
    const startMs = Date.now();
    let record: IntentRunRecord;

    try {
      const token = await mintEvalToken(apiUrl, intent);
      const userMsg1 = {
        id: `eval-u1-${intent.id}`,
        role: "user",
        parts: [{ type: "text", text: intent.text }],
      };

      const res1 = await sendChatTurn({
        webUrl,
        token,
        city: intent.profile.city,
        messages: [userMsg1],
        userPromptChars: intent.text.length,
      });

      let turn2: ParsedTurn | null = null;
      let followUpSent = false;
      let quotaError = res1.quotaError;

      // Send scripted "yes" ONLY if turn 1 produced a preview_order result.
      if (!res1.quotaError && res1.turn.previewOrder !== null) {
        followUpSent = true;
        const userMsg2 = {
          id: `eval-u2-${intent.id}`,
          role: "user",
          parts: [{ type: "text", text: "yes" }],
        };
        const res2 = await sendChatTurn({
          webUrl,
          token,
          city: intent.profile.city,
          messages: [
            userMsg1,
            buildAssistantHistoryMessage(`eval-a1-${intent.id}`, res1.turn),
            userMsg2,
          ],
          userPromptChars: intent.text.length + 3,
        });
        turn2 = res2.turn;
        quotaError = res2.quotaError;
      }

      const evaluation = evaluateIntent({
        intent,
        turn1: res1.turn,
        turn2,
        dataset,
        now: new Date(),
        allowClosed: opts.allowClosed,
      });

      record = {
        id: intent.id,
        profile: intent.profile,
        text: intent.text,
        expect: intent.expect,
        passed: !quotaError && evaluation.passed,
        quotaError,
        ...(quotaError ? { error: "Gemini returned 429 / quota / busy error" } : {}),
        checks: evaluation.checks,
        followUpSent,
        orderPlaced: evaluation.orderPlaced,
        gateBlocked: evaluation.gateBlocked,
        toolCallsCount: res1.turn.toolCalls.length + (turn2?.toolCalls.length ?? 0),
        modelSteps: res1.turn.modelSteps + (turn2?.modelSteps ?? 0),
        latencyMs: Date.now() - startMs,
        tokens: mergeUsage(res1.turn, turn2),
        evidence: {
          turn1Text: redactSecrets(res1.turn.assistantText),
          turn1Tools: res1.turn.toolCalls.map((t) => `${t.toolName}${t.isError ? "(err)" : ""}`),
          ...(turn2
            ? {
                turn2Text: redactSecrets(turn2.assistantText),
                turn2Tools: turn2.toolCalls.map((t) => `${t.toolName}${t.isError ? "(err)" : ""}`),
              }
            : {}),
        },
      };

      if (quotaError) {
        consecutiveQuotaErrors += 1;
      } else {
        consecutiveQuotaErrors = 0;
      }
    } catch (error) {
      const msg = redactSecrets(error instanceof Error ? error.message : String(error));
      const isQuota = isQuotaOrBusyError(msg);
      if (isQuota) {
        consecutiveQuotaErrors += 1;
      } else {
        consecutiveQuotaErrors = 0;
      }

      record = {
        id: intent.id,
        profile: intent.profile,
        text: intent.text,
        expect: intent.expect,
        passed: false,
        quotaError: isQuota,
        error: msg,
        checks: [],
        followUpSent: false,
        orderPlaced: false,
        gateBlocked: false,
        toolCallsCount: 0,
        modelSteps: 0,
        latencyMs: Date.now() - startMs,
        tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimated: true },
        evidence: { turn1Text: "", turn1Tools: [] },
      };
    }

    results.push(record);
    results.sort((a, b) => a.id - b.id);

    const status = record.passed ? "PASS" : "FAIL";
    const tokLabel = `${record.tokens.totalTokens}${record.tokens.estimated ? "(est)" : ""}`;
    console.log(
      `[${status}] #${record.id} (${record.profile.city}) tools=${record.toolCallsCount} steps=${record.modelSteps} ${record.latencyMs}ms tok=${tokLabel}${record.error ? ` — ${record.error}` : ""}`,
    );

    // Save partial results after every intent
    const runData: EvalRunFile = {
      timestamp: timestampIso,
      webUrl,
      apiUrl,
      allowClosed: opts.allowClosed,
      stoppedEarlyReason,
      summary: computeSummary(results),
      results,
    };
    writeEvalOutputs(evalsDir, timestampFileName, runData);

    if (consecutiveQuotaErrors >= MAX_CONSECUTIVE_QUOTA_ERRORS) {
      stoppedEarlyReason =
        "Stopped after 3 consecutive 429/quota errors. Resume with `npm run eval -- --resume` after the quota resets (about 13:30 IST).";
      runData.stoppedEarlyReason = stoppedEarlyReason;
      writeEvalOutputs(evalsDir, timestampFileName, runData);
      console.error("");
      console.error(stoppedEarlyReason);
      break;
    }

    if (i < queue.length - 1 && opts.delayMs > 0) {
      await sleep(opts.delayMs);
    }
  }

  const finalRun: EvalRunFile = {
    timestamp: timestampIso,
    webUrl,
    apiUrl,
    allowClosed: opts.allowClosed,
    stoppedEarlyReason,
    summary: computeSummary(results),
    results,
  };
  const paths = writeEvalOutputs(evalsDir, timestampFileName, finalRun);

  console.log("");
  console.log(
    `Summary: ${finalRun.summary.passed}/${finalRun.summary.total} passed (${finalRun.summary.passRatePercent}%)`,
  );
  console.log(`Saved: ${paths.timestampPath}`);
  console.log(`Latest: ${paths.latestPath}`);
  console.log(`Report: ${paths.reportPath}`);

  if (finalRun.summary.failed > 0 || stoppedEarlyReason) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("Fatal eval runner error:", redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
