export const CHAT_STORAGE_PREFIX = "twiggy_chat_history:";
export const MAX_STORED_MESSAGES = 40;
export const MAX_STORAGE_BYTES = 500_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export function getChatStorageKey(userIdOrEmail: string): string {
  return `${CHAT_STORAGE_PREFIX}${userIdOrEmail.trim().toLowerCase()}`;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidStoredMessage(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) {
    return false;
  }
  if (
    record.role !== "user" &&
    record.role !== "assistant" &&
    record.role !== "system"
  ) {
    return false;
  }
  if (!Array.isArray(record.parts)) {
    return false;
  }
  return true;
}

export function loadChatHistory<T = unknown>(
  key: string,
  storage: StorageLike | null = getDefaultStorage(),
): T[] {
  if (!storage) {
    return [];
  }

  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_STORAGE_BYTES) {
      return [];
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    const valid = parsed.filter(isValidStoredMessage);
    return valid.slice(-MAX_STORED_MESSAGES) as T[];
  } catch {
    return [];
  }
}

export function saveChatHistory(
  key: string,
  messages: readonly unknown[],
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }

  try {
    const trimmed = messages.slice(-MAX_STORED_MESSAGES);
    const serialized = JSON.stringify(trimmed);
    if (serialized.length > MAX_STORAGE_BYTES) {
      return false;
    }
    storage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

export function clearChatHistory(
  key: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) {
    return;
  }

  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

export function clearAllChatHistory(
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) {
    return;
  }

  try {
    if (typeof storage.length !== "number" || typeof storage.key !== "function") {
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(CHAT_STORAGE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage errors.
  }
}
