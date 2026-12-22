export const DEDUPED_TOOLS = new Set(["search_restaurants", "get_menu"]);
export const CACHE_CLEARING_TOOLS = new Set([
  "add_to_cart",
  "preview_order",
  "place_order",
  "cancel_order",
]);

export const DUPLICATE_CALL_NOTE =
  "Same search already done, explain the result to the user instead.";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value === "object" && value !== null) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function buildToolCallKey(toolName: string, args: unknown): string {
  return `${toolName}:${JSON.stringify(canonicalize(args ?? {}))}`;
}

export interface DuplicateToolGuard {
  check(toolName: string, args: unknown): { hit: true; result: unknown } | { hit: false };
  record(toolName: string, args: unknown, result: unknown): void;
  onToolExecuted(toolName: string): void;
  size(): number;
}

/**
 * Per-turn duplicate-call guard.
 * - Applies ONLY to search_restaurants and get_menu.
 * - Clears stored results whenever add_to_cart, preview_order, place_order, or cancel_order runs.
 * - view_cart and track_order always hit the backend.
 */
export function createDuplicateToolGuard(): DuplicateToolGuard {
  const cache = new Map<string, unknown>();

  return {
    check(toolName, args) {
      if (!DEDUPED_TOOLS.has(toolName)) {
        return { hit: false };
      }
      const key = buildToolCallKey(toolName, args);
      if (!cache.has(key)) {
        return { hit: false };
      }
      const previous = cache.get(key);
      if (typeof previous === "object" && previous !== null && !Array.isArray(previous)) {
        return {
          hit: true,
          result: {
            ...(previous as Record<string, unknown>),
            note: DUPLICATE_CALL_NOTE,
          },
        };
      }
      return {
        hit: true,
        result: {
          result: previous,
          note: DUPLICATE_CALL_NOTE,
        },
      };
    },

    record(toolName, args, result) {
      if (!DEDUPED_TOOLS.has(toolName)) {
        return;
      }
      // Don't cache errors so genuine transient failures can be retried.
      if (
        typeof result === "object" &&
        result !== null &&
        "error" in (result as Record<string, unknown>)
      ) {
        return;
      }
      cache.set(buildToolCallKey(toolName, args), result);
    },

    onToolExecuted(toolName) {
      if (CACHE_CLEARING_TOOLS.has(toolName)) {
        cache.clear();
      }
    },

    size() {
      return cache.size;
    },
  };
}

export interface ActivityItemInput {
  toolName: string;
  label: string;
  summary: string;
  badge: "running" | "done" | "blocked";
  details: unknown;
}

export interface GroupedActivityItem extends ActivityItemInput {
  count: number;
}

export function groupConsecutiveToolCalls(
  items: readonly ActivityItemInput[],
): GroupedActivityItem[] {
  const grouped: GroupedActivityItem[] = [];

  for (const item of items) {
    const prev = grouped[grouped.length - 1];
    if (
      prev &&
      prev.toolName === item.toolName &&
      prev.label === item.label &&
      prev.summary === item.summary &&
      prev.badge === item.badge
    ) {
      prev.count += 1;
    } else {
      grouped.push({ ...item, count: 1 });
    }
  }

  return grouped;
}
