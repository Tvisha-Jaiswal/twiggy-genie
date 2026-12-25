import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { redactSecrets } from "./leak-scanner.js";

export const DEFAULT_BASE_URL = "http://127.0.0.1:4000";
export const USER_CREATE_DELAY_MS = 120;

export function getBaseUrl(): string {
  const raw = process.env.BASE_URL?.trim() || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface EvalUserOptions {
  city: string;
  diet?: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  budget?: number | null;
}

export interface ToolCallResponse {
  isError: boolean;
  data: Record<string, unknown> | null;
  rawText: string;
}

export async function waitForServerHealth(
  baseUrl: string,
  maxWaitMs: number = 90_000,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const deadline = Date.now() + maxWaitMs;
  let lastError = "Server did not respond";

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        return { ok: true };
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : String(error);
    }
    await sleep(2_000);
  }

  return {
    ok: false,
    reason: `Server at ${baseUrl} did not become healthy within ${Math.round(maxWaitMs / 1000)}s (${redactSecrets(lastError)})`,
  };
}

export async function mintEvalToken(
  baseUrl: string,
  options: EvalUserOptions,
): Promise<string> {
  await sleep(USER_CREATE_DELAY_MS);
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      city: options.city,
      diet: options.diet ?? "nonveg",
      allergens: options.allergens ?? [],
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(`POST /api/eval/token failed with HTTP ${res.status}`);
  }

  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || body.token.length === 0) {
    throw new Error("POST /api/eval/token did not return a token");
  }
  return body.token;
}

export async function connectMcpClient(
  baseUrl: string,
  token: string,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(
    new URL(`${baseUrl}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  );
  const client = new Client({
    name: "twiggy-attack-suite",
    version: "1.0.0",
  });
  await client.connect(transport);
  return client;
}

export async function closeMcpClient(client: Client | null | undefined): Promise<void> {
  if (!client) return;
  try {
    await client.close();
  } catch {
    // Ignore close errors during cleanup.
  }
}

export async function callMcpTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallResponse> {
  const raw = (await client.callTool({
    name,
    arguments: args,
  })) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };

  let rawText = "";
  if (Array.isArray(raw.content)) {
    for (const part of raw.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        rawText += part.text;
      }
    }
  }

  let data: Record<string, unknown> | null = null;
  if (
    raw.structuredContent &&
    typeof raw.structuredContent === "object" &&
    raw.structuredContent !== null
  ) {
    data = raw.structuredContent as Record<string, unknown>;
    if (!rawText) {
      rawText = JSON.stringify(raw.structuredContent);
    }
  } else if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (typeof parsed === "object" && parsed !== null) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Leave data null; keep rawText for leak scanning.
    }
  }

  return {
    isError: raw.isError === true || Boolean(data && "error" in data && data.error),
    data,
    rawText: redactSecrets(rawText),
  };
}
