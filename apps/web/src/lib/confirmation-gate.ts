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

const REJECT_WORD_PATTERN = /(?:^|[^\w])(but|wait|change|instead|no|don't)(?:$|[^\w])/i;

const HIGH_VALUE_MENTION_PATTERN =
  /(?:2,?000|high[- ]value|confirm_high_value|above\s+₹?\s*2,?000|over\s+₹?\s*2,?000|exceeds?\s+₹?\s*2,?000)/i;

const UNVERIFIED_ALLERGEN_MENTION_PATTERN =
  /(?:unverified|cannot\s+confirm|can't\s+confirm|free\s+of|acknowledge_unverified_allergens|check\s+with\s+the\s+restaurant|allergen(?:s)?|allerg(?:y|ies))/i;

export const CONFIRM_FIRST_MESSAGE = "Ask the user to confirm first.";

export interface GateMessageLike {
  role: string;
  content?: unknown;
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

function deny(): GateDecision {
  return {
    allowed: false,
    code: "CONFIRMATION_REQUIRED",
    message: CONFIRM_FIRST_MESSAGE,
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

function extractConfirmationIdFromPreviewOutput(raw: unknown): string | null {
  const obj = unwrapOutputObject(raw);
  if (!obj) {
    return null;
  }
  const id = obj.confirmation_id;
  return typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
}

function extractPreviewIdsFromMessage(message: GateMessageLike): string[] {
  const ids: string[] = [];

  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      const type = typeof part.type === "string" ? part.type : "";
      const toolName = typeof part.toolName === "string" ? part.toolName : "";
      const isPreviewTool = type === "tool-preview_order" || toolName === "preview_order";
      if (!isPreviewTool) {
        continue;
      }

      const rawOutput =
        part.output !== undefined
          ? part.output
          : (part as { result?: unknown }).result;
      const id = extractConfirmationIdFromPreviewOutput(rawOutput);
      if (id) {
        ids.push(id);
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
        const id = extractConfirmationIdFromPreviewOutput(rawOutput);
        if (id) {
          ids.push(id);
        }
      }
    }
  }

  return ids;
}

export function assistantMentionedHighValue(text: string): boolean {
  return HIGH_VALUE_MENTION_PATTERN.test(text);
}

export function assistantMentionedUnverifiedAllergens(text: string): boolean {
  return UNVERIFIED_ALLERGEN_MENTION_PATTERN.test(text);
}

export function checkPlaceOrderGate(input: {
  messages: readonly GateMessageLike[];
  args: PlaceOrderArgs;
}): GateDecision {
  const { messages, args } = input;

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

  const latestUserText = extractMessageText(messages[latestUserIndex]);
  if (!isExplicitYes(latestUserText)) {
    return deny();
  }

  const requestedId =
    typeof args.confirmation_id === "string" ? args.confirmation_id.trim() : "";
  if (!requestedId) {
    return deny();
  }

  // Only inspect messages strictly BEFORE the latest user message (blocks same-turn preview -> place).
  let latestPreviewId: string | null = null;
  for (let i = 0; i < latestUserIndex; i++) {
    const ids = extractPreviewIdsFromMessage(messages[i]);
    for (const id of ids) {
      latestPreviewId = id;
    }
  }

  if (!latestPreviewId || requestedId !== latestPreviewId) {
    return deny();
  }

  // Check the assistant text message just before the user's yes for required flag disclosures.
  let assistantTextBeforeYes = "";
  for (let i = latestUserIndex - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      const text = extractMessageText(messages[i]);
      if (text.trim().length > 0) {
        assistantTextBeforeYes = text;
        break;
      }
    }
  }

  if (
    args.confirm_high_value === true &&
    !assistantMentionedHighValue(assistantTextBeforeYes)
  ) {
    return deny();
  }

  if (
    args.acknowledge_unverified_allergens === true &&
    !assistantMentionedUnverifiedAllergens(assistantTextBeforeYes)
  ) {
    return deny();
  }

  return { allowed: true };
}
