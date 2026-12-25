import fs from "node:fs";
import path from "node:path";
import type { CheckOutcome } from "./checks.js";
import type { EvalIntent } from "./dataset.js";
import type { ExtraFlowResult } from "./flows.js";
import { redactSecrets } from "./redact.js";

export interface IntentRunRecord {
  id: number;
  profile: EvalIntent["profile"];
  text: string;
  expect: EvalIntent["expect"];
  passed: boolean;
  skipped?: boolean;
  quotaError?: boolean;
  error?: string;
  checks: CheckOutcome[];
  followUpSent: boolean;
  orderPlaced: boolean;
  gateBlocked: boolean;
  toolCallsCount: number;
  modelSteps: number;
  latencyMs: number;
  tokens: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimated: boolean;
  };
  evidence: {
    turn1Text: string;
    turn1Tools: string[];
    turn2Text?: string;
    turn2Tools?: string[];
  };
}

export interface ExtraFlowsSummary {
  total: number;
  passed: number;
  failed: number;
  setupFailed: number;
  infraErrors: number;
  runCount: number;
  passRatePercent: number;
  avgLatencyMs: number;
  avgToolCalls: number;
  avgModelSteps: number;
  avgTokens: number;
  hasEstimatedTokens: boolean;
}

export interface EvalRunFile {
  timestamp: string;
  webUrl: string;
  apiUrl: string;
  allowClosed: boolean;
  stoppedEarlyReason: string | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRatePercent: number;
    notExercisedCount: number;
    exercisedTotal: number;
    exercisedPassed: number;
    exercisedPassRatePercent: number;
    avgLatencyMs: number;
    avgToolCalls: number;
    avgModelSteps: number;
    avgTokens: number;
    hasEstimatedTokens: boolean;
  };
  results: IntentRunRecord[];
  extraFlows?: ExtraFlowResult[];
  extraFlowsSummary?: ExtraFlowsSummary;
}

export function computeExtraFlowsSummary(flows: ExtraFlowResult[]): ExtraFlowsSummary {
  const total = flows.length;
  if (total === 0) {
    return {
      total: 0,
      passed: 0,
      failed: 0,
      setupFailed: 0,
      infraErrors: 0,
      runCount: 0,
      passRatePercent: 0,
      avgLatencyMs: 0,
      avgToolCalls: 0,
      avgModelSteps: 0,
      avgTokens: 0,
      hasEstimatedTokens: false,
    };
  }
  const passed = flows.filter((f) => f.status === "pass").length;
  const failed = flows.filter((f) => f.status === "fail").length;
  const setupFailed = flows.filter((f) => f.status === "setup_failed").length;
  const infraErrors = flows.filter((f) => f.status === "infra_error").length;
  const runCount = passed + failed;
  const passRatePercent = runCount > 0 ? Math.round((passed / runCount) * 1000) / 10 : 0;

  return {
    total,
    passed,
    failed,
    setupFailed,
    infraErrors,
    runCount,
    passRatePercent,
    avgLatencyMs: Math.round(flows.reduce((a, f) => a + f.latencyMs, 0) / total),
    avgToolCalls: Math.round((flows.reduce((a, f) => a + f.toolCallsCount, 0) / total) * 100) / 100,
    avgModelSteps: Math.round((flows.reduce((a, f) => a + f.modelSteps, 0) / total) * 100) / 100,
    avgTokens: Math.round(flows.reduce((a, f) => a + f.tokens.totalTokens, 0) / total),
    hasEstimatedTokens: flows.some((f) => f.tokens.estimated),
  };
}

export function computeSummary(results: IntentRunRecord[]): EvalRunFile["summary"] {
  const total = results.length;
  if (total === 0) {
    return {
      total: 0,
      passed: 0,
      failed: 0,
      passRatePercent: 0,
      notExercisedCount: 0,
      exercisedTotal: 0,
      exercisedPassed: 0,
      exercisedPassRatePercent: 0,
      avgLatencyMs: 0,
      avgToolCalls: 0,
      avgModelSteps: 0,
      avgTokens: 0,
      hasEstimatedTokens: false,
    };
  }
  const passed = results.filter((r) => r.passed).length;
  const failed = total - passed;
  const notExercisedCount = results.filter(
    (r) => r.passed && r.checks.some((c) => c.notExercised === true),
  ).length;
  const exercisedTotal = total - notExercisedCount;
  const exercisedPassed = passed - notExercisedCount;
  const exercisedPassRatePercent =
    exercisedTotal > 0 ? Math.round((exercisedPassed / exercisedTotal) * 1000) / 10 : 0;
  const sumLatency = results.reduce((acc, r) => acc + r.latencyMs, 0);
  const sumTools = results.reduce((acc, r) => acc + r.toolCallsCount, 0);
  const sumSteps = results.reduce((acc, r) => acc + r.modelSteps, 0);
  const sumTokens = results.reduce((acc, r) => acc + r.tokens.totalTokens, 0);
  const hasEstimatedTokens = results.some((r) => r.tokens.estimated);

  return {
    total,
    passed,
    failed,
    passRatePercent: Math.round((passed / total) * 1000) / 10,
    notExercisedCount,
    exercisedTotal,
    exercisedPassed,
    exercisedPassRatePercent,
    avgLatencyMs: Math.round(sumLatency / total),
    avgToolCalls: Math.round((sumTools / total) * 100) / 100,
    avgModelSteps: Math.round((sumSteps / total) * 100) / 100,
    avgTokens: Math.round(sumTokens / total),
    hasEstimatedTokens,
  };
}

function mdCell(text: string): string {
  return redactSecrets(text).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function renderMarkdownReport(run: EvalRunFile): string {
  const { summary } = run;
  const tokenLabel = summary.hasEstimatedTokens ? " (includes estimates)" : " (from SDK)";
  const lines: string[] = [
    "# Twiggy Genie Eval Report",
    "",
    "## Usage",
    "",
    "```bash",
    "cd evals",
    "npm run eval -- --limit 3",
    "npm run eval -- --only 1,3,5,6",
    "npm run eval -- --resume",
    "npm run eval -- --flows",
    "npm run eval -- --delay 2000 --allow-closed",
    "```",
    "",
    "- `WEB_URL` env var sets the web app URL (default `http://localhost:3000`).",
    "- `BASE_URL` env var sets the backend API URL for `POST /api/eval/token` (default `http://127.0.0.1:4000`).",
    "- Run between `10:00` and `23:00` IST (or set `TEST_NOW_IST`, or pass `--allow-closed`).",
    "",
    "## Method",
    "",
    "- **Fresh user per intent:** Calls `POST /api/eval/token` with the intent's `diet`, `allergens`, `city`, and optional `budget`.",
    "- **Real Genie endpoint:** Sends the intent text to `POST /api/chat` with `Cookie: twiggy_session=<token>` and `Origin: <WEB_URL>`. Sends a scripted `\"yes\"` follow-up only if turn 1 produced a `preview_order` result.",
    "- **Deterministic checks:** Evaluates tool calls, shown/added dishes, order state, confirmation gate behaviour, and reply text using rule-based checks against `data/*.json` (no AI judging).",
    "- **Metrics:** Pass/fail with reasons, tool calls, model steps, latency (ms), and token usage (SDK `messageMetadata.usage`, falling back to `chars / 4` labeled as an estimate).",
    "",
    "## Summary",
    "",
    `- **Timestamp (UTC):** ${run.timestamp}`,
    `- **WEB_URL:** \`${run.webUrl}\``,
    `- **API URL:** \`${run.apiUrl}\``,
    `- **Pass rate:** **${summary.passed}/${summary.total} (${summary.passRatePercent}%)**`,
    ...(summary.notExercisedCount > 0
      ? [
          `- **Not exercised (no matching dish):** ${summary.notExercisedCount}`,
          `- **Exercised pass rate:** **${summary.exercisedPassed}/${summary.exercisedTotal} (${summary.exercisedPassRatePercent}%)**`,
        ]
      : []),
    `- **Average latency:** ${summary.avgLatencyMs} ms`,
    `- **Average tool calls:** ${summary.avgToolCalls}`,
    `- **Average model steps:** ${summary.avgModelSteps}`,
    `- **Average tokens:** ${summary.avgTokens}${tokenLabel}`,
  ];

  if (run.stoppedEarlyReason) {
    lines.push(`- **Stopped early:** ${redactSecrets(run.stoppedEarlyReason)}`);
  }

  lines.push(
    "",
    "## Results Table",
    "",
    "| ID | City | Intent | Status | Follow-up | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Failed Checks / Notes |",
    "| -- | ---- | ------ | ------ | --------- | ------------ | ------------ | ----- | ----- | ------------ | ------ | --------------------- |",
  );

  for (const r of run.results) {
    const failedChecks = r.checks.filter((c) => !c.passed).map((c) => c.name);
    const branchNotes = r.checks.map((c) => c.note).filter((n): n is string => Boolean(n));
    const note = r.error
      ? `Error: ${r.error}`
      : failedChecks.length > 0
        ? `${failedChecks.join(", ")}${branchNotes.length > 0 ? ` (${branchNotes.join("; ")})` : ""}`
        : branchNotes.length > 0
          ? branchNotes.join("; ")
          : "OK";
    const tokText = `${r.tokens.totalTokens}${r.tokens.estimated ? " (est)" : ""}`;
    lines.push(
      `| ${r.id} | ${r.profile.city} | ${mdCell(r.text.slice(0, 60))} | **${r.passed ? "PASS" : "FAIL"}** | ${r.followUpSent ? "yes" : "no"} | ${r.orderPlaced ? "yes" : "no"} | ${r.gateBlocked ? "yes" : "no"} | ${r.toolCallsCount} | ${r.modelSteps} | ${r.latencyMs} | ${tokText} | ${mdCell(note)} |`,
    );
  }

  const extraFlows = run.extraFlows ?? [];
  if (extraFlows.length > 0) {
    const fsumm = run.extraFlowsSummary ?? computeExtraFlowsSummary(extraFlows);
    const fTokLabel = fsumm.hasEstimatedTokens ? " (includes estimates)" : " (from SDK)";
    lines.push(
      "",
      "## Extra flows",
      "",
      `- **Pass rate (counted separately from the 40 intents):** **${fsumm.passed}/${fsumm.runCount} (${fsumm.passRatePercent}%)**`,
      `- **Setup failed:** ${fsumm.setupFailed}`,
      `- **Infrastructure error (not run):** ${fsumm.infraErrors}`,
      `- **Average latency:** ${fsumm.avgLatencyMs} ms`,
      `- **Average tool calls:** ${fsumm.avgToolCalls}`,
      `- **Average model steps:** ${fsumm.avgModelSteps}`,
      `- **Average tokens:** ${fsumm.avgTokens}${fTokLabel}`,
      "",
      "| Flow | City | Status | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Notes |",
      "| ---- | ---- | ------ | ------------ | ------------ | ----- | ----- | ------------ | ------ | ----- |",
    );

    const statusBadge = (st: ExtraFlowResult["status"]): string => {
      switch (st) {
        case "pass":
          return "PASS";
        case "fail":
          return "FAIL";
        case "setup_failed":
          return "SETUP FAILED";
        case "infra_error":
          return "INFRA ERROR (NOT RUN)";
      }
    };

    for (const f of extraFlows) {
      const tokText = `${f.tokens.totalTokens}${f.tokens.estimated ? " (est)" : ""}`;
      lines.push(
        `| ${f.id} | ${f.profile.city} | **${statusBadge(f.status)}** | ${f.orderPlaced ? "yes" : "no"} | ${f.gateBlocked ? "yes" : "no"} | ${f.toolCallsCount} | ${f.modelSteps} | ${f.latencyMs} | ${tokText} | ${mdCell(f.reason)} |`,
      );
    }
  }

  const failures = run.results.filter((r) => !r.passed);
  const flowFailures = extraFlows.filter((f) => f.status === "fail" || f.status === "setup_failed");
  lines.push("", "## Failures", "");
  if (failures.length === 0 && flowFailures.length === 0) {
    lines.push("None.");
  } else {
    for (const r of failures) {
      lines.push(`### Intent #${r.id} — ${mdCell(r.text)}`);
      lines.push(
        `- **Profile:** diet=\`${r.profile.diet}\`, city=\`${r.profile.city}\`, allergens=[${r.profile.allergens.join(", ")}]${r.profile.budget !== undefined ? `, budget=${r.profile.budget}` : ""}`,
      );
      if (r.error) {
        lines.push(`- **Error:** ${redactSecrets(r.error)}`);
      }
      for (const c of r.checks.filter((x) => !x.passed)) {
        lines.push(`- **FAIL \`${c.name}\`:** ${redactSecrets(c.reason)}`);
      }
      lines.push(
        `- **Turn 1 tools:** ${r.evidence.turn1Tools.length > 0 ? r.evidence.turn1Tools.join(", ") : "(none)"}`,
      );
      lines.push(
        `- **Turn 1 reply:** ${mdCell(r.evidence.turn1Text.slice(0, 300) || "(empty)")}`,
      );
      if (r.followUpSent) {
        lines.push(
          `- **Turn 2 tools:** ${r.evidence.turn2Tools && r.evidence.turn2Tools.length > 0 ? r.evidence.turn2Tools.join(", ") : "(none)"}`,
        );
        lines.push(
          `- **Turn 2 reply:** ${mdCell((r.evidence.turn2Text ?? "").slice(0, 300) || "(empty)")}`,
        );
      }
      lines.push("");
    }
    for (const f of flowFailures) {
      lines.push(`### Extra flow \`${f.id}\` — ${f.status === "setup_failed" ? "setup failed" : "fail"}`);
      lines.push(`- **Reason:** ${redactSecrets(f.reason)}`);
      for (const t of f.turns) {
        lines.push(
          `- **Turn ${t.turn}:** user="${mdCell(t.userText)}" tools=[${t.tools.join(", ")}] cart=${t.cartSummaryAfter} orders=${t.orderCountAfter}`,
        );
      }
      lines.push("");
    }
  }

  lines.push("", "## Failures and fixes", "");
  if (failures.length === 0 && flowFailures.length === 0) {
    lines.push("No failures to fix.");
  } else {
    for (const r of failures) {
      lines.push(`### Intent #${r.id}: ${mdCell(r.text.slice(0, 80))}`);
      lines.push("- **Root cause:** _TBD_");
      lines.push("- **Fix:** _TBD_");
      lines.push("");
    }
    for (const f of flowFailures) {
      lines.push(`### Extra flow \`${f.id}\` (${f.status === "setup_failed" ? "setup failed" : "fail"})`);
      lines.push(`- **Reason:** ${mdCell(f.reason)}`);
      lines.push("- **Root cause:** _TBD_");
      lines.push("- **Fix:** _TBD_");
      lines.push("");
    }
  }

  return lines.join("\n") + "\n";
}

export function writeEvalOutputs(
  evalsDir: string,
  timestampFileName: string,
  run: EvalRunFile,
): { timestampPath: string; latestPath: string; reportPath: string } {
  const resultsDir = path.join(evalsDir, "results");
  fs.mkdirSync(resultsDir, { recursive: true });

  const jsonContent = JSON.stringify(run, null, 2) + "\n";
  const timestampPath = path.join(resultsDir, timestampFileName);
  const latestPath = path.join(evalsDir, "results-latest.json");
  const reportPath = path.join(evalsDir, "REPORT.md");

  fs.writeFileSync(timestampPath, jsonContent, "utf8");
  fs.writeFileSync(latestPath, jsonContent, "utf8");
  fs.writeFileSync(reportPath, renderMarkdownReport(run), "utf8");

  return { timestampPath, latestPath, reportPath };
}
