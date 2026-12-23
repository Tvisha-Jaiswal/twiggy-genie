export const BACKEND_TIMEOUT_MS = 60_000;

export interface CleanApiError {
  code: string;
  message: string;
}

export type BackendResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: CleanApiError };

export function getBackendBaseUrl(rawUrl: string | undefined = process.env.BACKEND_URL): string {
  const url = rawUrl?.trim();
  if (!url) {
    throw new Error("BACKEND_URL is not configured");
  }
  return url.replace(/\/+$/, "");
}

export function toCleanBackendError(status: number, path: string): CleanApiError {
  if (status === 400) {
    return {
      code: "INVALID_REQUEST",
      message: "Please check the details you entered and try again.",
    };
  }
  if (status === 401) {
    if (path.includes("/auth/login")) {
      return {
        code: "INVALID_CREDENTIALS",
        message: "Incorrect email or password. Please try again.",
      };
    }
    return {
      code: "UNAUTHORIZED",
      message: "Your session has expired. Please log in again.",
    };
  }
  if (status === 403 && path.includes("/auth/change-password")) {
    return {
      code: "INVALID_CURRENT_PASSWORD",
      message: "Current password is incorrect.",
    };
  }
  if (status === 404) {
    return {
      code: "NOT_FOUND",
      message: "The requested item was not found.",
    };
  }
  if (status === 409) {
    if (path.includes("/auth/signup")) {
      return {
        code: "EMAIL_EXISTS",
        message: "An account with this email already exists. Try logging in instead.",
      };
    }
    return {
      code: "CONFLICT",
      message: "This action could not be completed due to a conflict.",
    };
  }
  if (status === 429) {
    return {
      code: "RATE_LIMITED",
      message: "Too many attempts. Please wait a minute and try again.",
    };
  }
  if (status === 503) {
    return {
      code: "BACKEND_UNAVAILABLE",
      message: "The server is temporarily unavailable. Please try again shortly.",
    };
  }
  return {
    code: "SERVER_ERROR",
    message: "Something went wrong. Please try again shortly.",
  };
}

export async function callBackend<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    fetchImpl?: typeof fetch;
    backendUrl?: string;
    timeoutMs?: number;
  } = {},
): Promise<BackendResult<T>> {
  let baseUrl: string;
  try {
    baseUrl = getBackendBaseUrl(options.backendUrl);
  } catch {
    return {
      ok: false,
      status: 503,
      error: {
        code: "BACKEND_UNAVAILABLE",
        message: "Backend service is not configured. Please try again later.",
      },
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? BACKEND_TIMEOUT_MS;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  try {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = contentType.toLowerCase().includes("application/json");

    if (!response.ok) {
      return {
        ok: false,
        status: response.status >= 400 && response.status < 600 ? response.status : 502,
        error: toCleanBackendError(response.status, path),
      };
    }

    if (!isJson) {
      return {
        ok: false,
        status: 502,
        error: {
          code: "BACKEND_UNAVAILABLE",
          message: "Received an unexpected response from the server. Please try again.",
        },
      };
    }

    const data = (await response.json()) as T;
    return { ok: true, status: response.status, data };
  } catch {
    return {
      ok: false,
      status: 503,
      error: {
        code: "BACKEND_UNAVAILABLE",
        message: "Could not reach the server. Please try again shortly.",
      },
    };
  }
}
