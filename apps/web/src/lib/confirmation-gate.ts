import { now as clockNow } from "./clock";

export const EXPLICIT_YES_PHRASES = new Set([
  "yes",
  "yeah",
  "yep",
  "yes please",
  "confirm",
  "confirmed",
  "place it",
  "order it",
  "place the order",
  "go ahead",
  "haan",
  "ha",
]);

export type ConfirmationFlag = "high_value" | "unverified_allergens";

export interface ConfirmFlagsMetadata {
  action: "confirm_flags";
  confirmation_id: string;
  flags: ConfirmationFlag[];
}

const REJECT_WORD_PATTERN = /(?:^|[^\w])(but|wait|change|instead|no|don't)(?:$|[^\w])/i;

const HIGH_VALUE_THRESHOLD = 2000;

export const CONFIRM_FIRST_MESSAGE = "Ask the user to confirm first.";
export const CONFIRM_CARD_REQUIRED_MESSAGE =
  "Please use the confirmation card below and click 'Proceed with order' to confirm this order.";

export interface GateMessageLike {
  role: string;
  content?: unknown;
  metadata?: unknown;
  parts?: Array<Record<string, unknown>>;
}

export interface PlaceOrderArgs {
  confirmation_id?: unknown;
  confirm_high_value?: unknown;
  acknowledge_unverified_allergens?: unknown;
}

export type GateDecision =
  | { allowed: true }
  | { allowed: false; code: "CONFIRMATION_REQUIRED"; message: string };

export interface PreviewSummary {
  confirmation_id: string;
  expires_at: string | null;
  grand_total: number;
  restaurant_count: number;
  eta_minutes_list: Array<{ restaurant_name: string; eta_minutes: number }>;
  delivery_address: string | null;
  unverified_allergens: string[];
  requires_high_value: boolean;
  requires_allergens: boolean;
  required_flags: ConfirmationFlag[];
}

function deny(message: string = CONFIRM_FIRST_MESSAGE): GateDecision {
  return {
    allowed: false,
    code: "CONFIRMATION_REQUIRED",
    message,
  };
}

export function extractMessageText(message: GateMessageLike): string {
  if (typeof message.content === "string") {
    return message.content;
  }

  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join(" ")
      .trim();
  }

  if (Array.isArray(message.content)) {
    return message.content
      .filter(
        (part): part is { type: "text"; text: string } =>
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string",
      )
      .map((part) => part.text)
      .join(" ")
      .trim();
  }

  return "";
}

export function isExplicitYes(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }

  if (trimmed.includes("?")) {
    return false;
  }

  if (REJECT_WORD_PATTERN.test(trimmed)) {
    return false;
  }

  const normalized = trimmed
    .toLowerCase()
    .replace(/[.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return EXPLICIT_YES_PHRASES.has(normalized);
}

export function parseConfirmFlagsMetadata(
  raw: unknown,
): ConfirmFlagsMetadata | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  if (record.action !== "confirm_flags") {
    return null;
  }

  const confirmationId =
    typeof record.confirmation_id === "string"
      ? record.confirmation_id.trim()
      : "";
  if (!confirmationId) {
    return null;
  }

  if (!Array.isArray(record.flags)) {
    return null;
  }

  const validFlags: ConfirmationFlag[] = [];
  for (const item of record.flags) {
    if (item === "high_value" || item === "unverified_allergens") {
      if (!validFlags.includes(item)) {
        validFlags.push(item);
      }
    }
  }

  return {
    action: "confirm_flags",
    confirmation_id: confirmationId,
    flags: validFlags,
  };
}

function unwrapOutputObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return unwrapOutputObject(parsed);
    } catch {
      return null;
    }
  }

  if (typeof raw !== "object" || raw === null) {
    return null;
  }

  const record = raw as Record<string, unknown>;

  if (
    record.structuredContent &&
    typeof record.structuredContent === "object" &&
    record.structuredContent !== null
  ) {
    return record.structuredContent as Record<string, unknown>;
  }

  if (
    record.type === "json" &&
    record.value &&
    typeof record.value === "object" &&
    record.value !== null
  ) {
    return record.value as Record<string, unknown>;
  }

  if (Array.isArray(record.content)) {
    for (const entry of record.content) {
      if (
        typeof entry === "object" &&
        entry !== null &&
        (entry as { type?: unknown }).type === "text" &&
        typeof (entry as { text?: unknown }).text === "string"
      ) {
        const parsed = unwrapOutputObject((entry as { text: string }).text);
        if (parsed) {
          return parsed;
        }
      }
    }
  }

  return record;
}

export function extractPreviewSummaryFromOutput(
  raw: unknown,
): PreviewSummary | null {
  const obj = unwrapOutputObject(raw);
  if (!obj || ("error" in obj && obj.error)) {
    return null;
  }

  const id =
    typeof obj.confirmation_id === "string" ? obj.confirmation_id.trim() : "";
  if (!id) {
    return null;
  }

  const grandTotal =
    typeof obj.grand_total === "number" && Number.isFinite(obj.grand_total)
      ? obj.grand_total
      : typeof obj.total === "number" && Number.isFinite(obj.total)
        ? obj.total
        : 0;

  const restaurantsRaw = Array.isArray(obj.restaurants) ? obj.restaurants : [];
  const etaList: Array<{ restaurant_name: string; eta_minutes: number }> = [];
  for (const entry of restaurantsRaw) {
    if (typeof entry !== "object" || entry === null) continue;
    const group = entry as Record<string, unknown>;
    const rest =
      typeof group.restaurant === "object" && group.restaurant !== null
        ? (group.restaurant as Record<string, unknown>)
        : {};
    const name =
      typeof rest.name === "string" && rest.name.trim()
        ? rest.name.trim()
        : "Restaurant";
    const eta =
      typeof group.eta_minutes === "number" && Number.isFinite(group.eta_minutes)
        ? group.eta_minutes
        : null;
    if (eta !== null) {
      etaList.push({ restaurant_name: name, eta_minutes: eta });
    }
  }

  const restaurantCount =
    typeof obj.restaurant_count === "number" &&
    Number.isFinite(obj.restaurant_count)
      ? obj.restaurant_count
      : restaurantsRaw.length;

  const unverifiedAllergens = Array.isArray(obj.unverified_allergens)
    ? obj.unverified_allergens.filter(
        (a): a is string => typeof a === "string" && a.trim().length > 0,
      )
    : [];

  const requiresHighValue =
    obj.requires_high_value_confirmation === true ||
    grandTotal > HIGH_VALUE_THRESHOLD;
  const requiresAllergens =
    obj.requires_allergen_acknowledgement === true ||
    unverifiedAllergens.length > 0;

  const requiredFlags: ConfirmationFlag[] = [];
  if (requiresHighValue) {
    requiredFlags.push("high_value");
  }
  if (requiresAllergens) {
    requiredFlags.push("unverified_allergens");
  }

  return {
    confirmation_id: id,
    expires_at:
      typeof obj.expires_at === "string" && obj.expires_at.trim()
        ? obj.expires_at.trim()
        : null,
    grand_total: grandTotal,
    restaurant_count: restaurantCount,
    eta_minutes_list: etaList,
    delivery_address:
      typeof obj.delivery_address === "string" && obj.delivery_address.trim()
        ? obj.delivery_address.trim()
        : null,
    unverified_allergens: unverifiedAllergens,
    requires_high_value: requiresHighValue,
    requires_allergens: requiresAllergens,
    required_flags: requiredFlags,
  };
}

function extractPreviewsFromMessage(
  message: GateMessageLike,
): PreviewSummary[] {
  const summaries: PreviewSummary[] = [];

  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      const type = typeof part.type === "string" ? part.type : "";
      const toolName = typeof part.toolName === "string" ? part.toolName : "";
      const isPreviewTool =
        type === "tool-preview_order" || toolName === "preview_order";
      if (!isPreviewTool) {
        continue;
      }

      const rawOutput =
        part.output !== undefined
          ? part.output
          : (part as { result?: unknown }).result;
      const summary = extractPreviewSummaryFromOutput(rawOutput);
      if (summary) {
        summaries.push(summary);
      }
    }
  }

  if (Array.isArray(message.content)) {
    for (const entry of message.content) {
      if (typeof entry !== "object" || entry === null) continue;
      const part = entry as Record<string, unknown>;
      if (part.type === "tool-result" && part.toolName === "preview_order") {
        const rawOutput =
          part.output !== undefined ? part.output : part.result;
        const summary = extractPreviewSummaryFromOutput(rawOutput);
        if (summary) {
          summaries.push(summary);
        }
      }
    }
  }

  return summaries;
}

export function isPreviewExpired(
  expiresAt: string | null,
  nowMs: number = clockNow().getTime(),
): boolean {
  if (!expiresAt) {
    return true;
  }
  const expiryMs = Date.parse(expiresAt);
  if (Number.isNaN(expiryMs)) {
    return true;
  }
  return nowMs >= expiryMs;
}

function isCancelOrderMessage(text: string): boolean {
  return /\bcancel\s+this\s+order\b|\bcancel\s+order\b/i.test(text.trim());
}

/**
 * Checks whether place_order is allowed to execute.
 * - Normal orders (no flags required): require a typed explicit yes and matching confirmation_id
 *   from a preview_order strictly BEFORE the latest user message.
 * - Flagged orders (grand_total > 2000, unverified allergens present, or either flag true in args):
 *   a typed "yes" is NEVER sufficient. Requires the latest user message to be a structured
 *   metadata action { action: "confirm_flags", confirmation_id, flags } matching the latest
 *   preview's confirmation_id and containing every required flag.
 */
export function checkPlaceOrderGate(input: {
  messages: readonly GateMessageLike[];
  args: PlaceOrderArgs;
  nowMs?: number;
}): GateDecision {
  const { messages, args, nowMs = clockNow().getTime() } = input;

  // Find the latest user message index.
  let latestUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      latestUserIndex = i;
      break;
    }
  }

  if (latestUserIndex === -1) {
    return deny();
  }

  const latestUserMsg = messages[latestUserIndex];
  const latestUserText = extractMessageText(latestUserMsg);
  const structuredAction = parseConfirmFlagsMetadata(latestUserMsg.metadata);

  if (isCancelOrderMessage(latestUserText) && !structuredAction) {
    return deny();
  }

  const requestedId =
    typeof args.confirmation_id === "string" ? args.confirmation_id.trim() : "";
  if (!requestedId) {
    return deny();
  }

  // Only inspect messages strictly BEFORE the latest user message (blocks same-turn preview -> place).
  let latestPreview: PreviewSummary | null = null;
  for (let i = 0; i < latestUserIndex; i++) {
    const previews = extractPreviewsFromMessage(messages[i]);
    for (const preview of previews) {
      latestPreview = preview;
    }
  }

  if (!latestPreview || requestedId !== latestPreview.confirmation_id) {
    return deny();
  }

  if (latestPreview.expires_at && isPreviewExpired(latestPreview.expires_at, nowMs)) {
    return deny("This order preview has expired. Please review your cart again.");
  }

  const needsHighValue =
    latestPreview.requires_high_value || args.confirm_high_value === true;
  const needsAllergens =
    latestPreview.requires_allergens ||
    args.acknowledge_unverified_allergens === true;
  const needsCardConfirmation = needsHighValue || needsAllergens;

  if (needsCardConfirmation) {
    // Typed "yes" can NEVER unlock high-value or allergen flags.
    if (!structuredAction) {
      return deny(CONFIRM_CARD_REQUIRED_MESSAGE);
    }

    if (structuredAction.confirmation_id !== latestPreview.confirmation_id) {
      return deny(CONFIRM_CARD_REQUIRED_MESSAGE);
    }

    if (needsHighValue && !structuredAction.flags.includes("high_value")) {
      return deny(CONFIRM_CARD_REQUIRED_MESSAGE);
    }

    if (
      needsAllergens &&
      !structuredAction.flags.includes("unverified_allergens")
    ) {
      return deny(CONFIRM_CARD_REQUIRED_MESSAGE);
    }

    return { allowed: true };
  }

  // Normal unflagged order: accept a typed explicit yes or matching confirm_flags action.
  if (!isExplicitYes(latestUserText)) {
    return deny();
  }

  return { allowed: true };
}
