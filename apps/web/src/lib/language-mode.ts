export type LanguageMode = "english" | "hinglish";

// Unambiguous Roman-script Hindi words (excludes common English words like do, ha, please, kal, to, me, hi).
export const HINGLISH_WORDS = new Set([
  "hai",
  "hain",
  "kya",
  "chahiye",
  "mujhe",
  "nahi",
  "nahin",
  "bhai",
  "kuch",
  "acha",
  "accha",
  "haan",
  "han",
  "dena",
  "karo",
  "batao",
  "btao",
  "mera",
  "meri",
  "mere",
  "kitna",
  "kitne",
  "aur",
  "yaar",
  "aaj",
  "abhi",
  "thik",
  "theek",
  "wala",
  "wali",
  "bhi",
  "dikhao",
  "dikhana",
  "mangwana",
  "karna",
  "dedo",
  "lao",
  "bhejo",
  "sasta",
  "teekha",
  "zyada",
  "thoda",
  "sab",
  "koi",
  "kaise",
  "kahan",
  "kyun",
  "kab",
  "hum",
  "main",
  "mujko",
  "mujhko",
  "tujhe",
  "apna",
  "aap",
  "yeh",
  "woh",
  "unka",
  "uska",
  "bahut",
  "bohot",
  "mast",
  "badhiya",
  "shukriya",
  "dhanyawad",
  "khaana",
  "khana",
]);

export interface LanguageMessageLike {
  role: string;
  content?: unknown;
  parts?: Array<Record<string, unknown>>;
}

function getMessageText(message: LanguageMessageLike): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join(" ");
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
      .join(" ");
  }
  return "";
}

export function isHinglishMessage(text: string): boolean {
  const words = text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 0);

  if (words.length === 0) {
    return false;
  }

  let hinglishCount = 0;
  for (const word of words) {
    if (HINGLISH_WORDS.has(word)) {
      hinglishCount += 1;
    }
  }

  // Count as Hinglish only if at least 2 Hinglish words appear OR more than half the words are Hinglish.
  return hinglishCount >= 2 || hinglishCount > words.length / 2;
}

export function detectLanguageMode(
  messages: readonly LanguageMessageLike[],
): LanguageMode {
  const userTexts = messages
    .filter((msg) => msg.role === "user")
    .map(getMessageText)
    .filter((text) => text.trim().length > 0);

  if (userTexts.length < 2) {
    return "english";
  }

  const lastTwo = userTexts.slice(-2);
  return lastTwo.every(isHinglishMessage) ? "hinglish" : "english";
}

export function getLanguageInstruction(mode: LanguageMode): string {
  return mode === "hinglish" ? "Reply in Hinglish." : "Reply in English.";
}
