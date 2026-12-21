import cors, { type CorsOptions } from "cors";

export const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3000"] as const;

export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === "") {
    return [...DEFAULT_ALLOWED_ORIGINS];
  }

  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*");
}

export function createCorsMiddleware(allowedOriginsRaw: string | undefined = process.env.ALLOWED_ORIGINS) {
  const allowedSet = new Set(parseAllowedOrigins(allowedOriginsRaw));

  const options: CorsOptions = {
    origin(origin, callback) {
      // Allow non-browser clients (no Origin header).
      if (!origin) {
        callback(null, true);
        return;
      }

      // Never emit wildcard "*"; echo only explicitly allowed origins.
      callback(null, allowedSet.has(origin));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "Accept",
      "Mcp-Protocol-Version",
      "Mcp-Session-Id",
    ],
    credentials: false,
  };

  return cors(options);
}
