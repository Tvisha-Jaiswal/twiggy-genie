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
    <div className="w-full min-w-0 max-w-xl rounded-lg border border-orange-100 bg-orange-50/40 px-3 py-1 text-sm text-gray-700">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 text-left"
      >
        <span className="min-w-0 flex-1 break-words">
          <span className="font-semibold text-gray-800">Genie used:</span>{" "}
          <span className={hasBlocked ? "text-red-700" : isRunning ? "text-orange-700" : "text-gray-600"}>
            {headline}
          </span>
        </span>
        <span className="shrink-0 text-sm font-medium text-orange-700">
          {expanded ? "Hide" : "Steps"}
        </span>
      </button>

      {expanded ? (
        <div className="mt-1 space-y-2 border-t border-orange-100 pt-2 pb-1">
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
              <div key={`${item.toolName}-${idx}`} className="min-w-0 rounded-md bg-white/80 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium text-gray-900">
                    {item.label}
                    {item.count > 1 ? ` ×${item.count}` : ""}
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${badgeClass}`}>
                    {badgeLabel}
                  </span>
                </div>
                <p className="mt-1 break-words text-sm text-gray-600">
                  {item.badge === "blocked" ? toFriendlyMessage(item.summary) : item.summary}
                </p>
                <details className="mt-1.5 min-w-0 text-xs text-gray-500">
                  <summary className="flex min-h-11 cursor-pointer select-none items-center text-sm hover:text-gray-700">
                    Details
                  </summary>
                  {item.badge === "blocked" ? (
                    <p className="mt-1 break-words text-sm text-red-700">
                      {toFriendlyMessage(item.summary)}
                    </p>
                  ) : null}
                  <pre className="mt-1 max-h-40 w-full max-w-full overflow-auto whitespace-pre-wrap break-all rounded bg-gray-50 p-2 font-mono text-xs text-gray-700">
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
