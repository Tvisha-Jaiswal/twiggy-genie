"use client";

import { useState } from "react";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import {
  groupConsecutiveToolCalls,
  type ActivityItemInput,
} from "@/lib/tool-dedup";

const REDACTED_KEYS = new Set(["confirmation_id", "token", "authorization", "cookie"]);

function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSensitive);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      out[key] = "[hidden]";
    } else {
      out[key] = redactSensitive(entry);
    }
  }
  return out;
}

export function ToolActivityLine({ items }: { items: ActivityItemInput[] }) {
  const [expanded, setExpanded] = useState(false);

  if (items.length === 0) {
    return null;
  }

  const grouped = groupConsecutiveToolCalls(items);
  const headline = grouped
    .map((g) => `${g.summary}${g.count > 1 ? ` (×${g.count})` : ""}`)
    .join(" · ");

  const hasBlocked = grouped.some((g) => g.badge === "blocked");
  const isRunning = grouped.some((g) => g.badge === "running");

  return (
    <div className="w-full max-w-xl rounded-lg border border-orange-100 bg-orange-50/40 px-3 py-1.5 text-xs text-gray-700">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="truncate">
          <span className="font-semibold text-gray-800">Genie used:</span>{" "}
          <span className={hasBlocked ? "text-red-700" : isRunning ? "text-orange-700" : "text-gray-600"}>
            {headline}
          </span>
        </span>
        <span className="shrink-0 text-[11px] font-medium text-orange-700">
          {expanded ? "Hide" : "Steps"}
        </span>
      </button>

      {expanded ? (
        <div className="mt-2 space-y-2 border-t border-orange-100 pt-2">
          {grouped.map((item, idx) => {
            const badgeClass =
              item.badge === "blocked"
                ? "bg-red-100 text-red-800"
                : item.badge === "done"
                  ? "bg-green-100 text-green-800"
                  : "bg-orange-100 text-orange-800";
            const badgeLabel =
              item.badge === "blocked"
                ? "Blocked"
                : item.badge === "done"
                  ? "Done"
                  : "Running";

            return (
              <div key={`${item.toolName}-${idx}`} className="rounded-md bg-white/80 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-gray-900">
                    {item.label}
                    {item.count > 1 ? ` ×${item.count}` : ""}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeClass}`}>
                    {badgeLabel}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-gray-600">
                  {item.badge === "blocked" ? toFriendlyMessage(item.summary) : item.summary}
                </p>
                <details className="mt-1 text-[10px] text-gray-500">
                  <summary className="cursor-pointer select-none hover:text-gray-700">
                    Details
                  </summary>
                  {item.badge === "blocked" ? (
                    <p className="mt-1 text-[10px] text-red-700">
                      {toFriendlyMessage(item.summary)}
                    </p>
                  ) : null}
                  <pre className="mt-1 max-h-36 overflow-auto rounded bg-gray-50 p-2 font-mono text-[10px] text-gray-700">
                    {JSON.stringify(redactSensitive(item.details), null, 2)}
                  </pre>
                </details>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
