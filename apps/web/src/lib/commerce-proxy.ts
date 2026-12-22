import { NextResponse } from "next/server";
import { BACKEND_TIMEOUT_MS, getBackendBaseUrl } from "./backend";
import { rejectCrossSiteIfNeeded } from "./csrf";
import { clearSessionCookie, getSessionTokenFromRequest } from "./session";

const SAFE_COMMERCE_ERROR_CODES = new Set([
  "ADDRESS_REQUIRED",
  "TOO_MANY_RESTAURANTS",
  "SAFETY_CONFLICT",
  "RESTAURANT_CLOSED",
  "INVALID_QUANTITY",
  "EMPTY_CART",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
  "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_MISMATCH",
  "CONFIRMATION_ALREADY_USED",
  "INVALID_CONFIRMATION",
  "ORDER_SELECTION_REQUIRED",
  "CANNOT_CANCEL",
  "ALREADY_CANCELLED",
  "ORDER_NOT_FOUND",
  "DISH_NOT_FOUND",
  "CART_ITEM_NOT_FOUND",
  "VALIDATION_ERROR",
]);

export interface CartDishItem {
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  image_url?: string | null;
}

export interface CartRestaurantGroup {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    open_hours: string;
    is_open: boolean;
  };
  items: CartDishItem[];
  subtotal: number;
}

export interface CartResponse {
  restaurant_count: number;
  restaurants: CartRestaurantGroup[];
  subtotal: number;
  grand_total: number;
  total: number;
}

export function getTotalCartItemCount(cart: CartResponse | null): number {
  if (!cart) return 0;
  let total = 0;
  for (const group of cart.restaurants) {
    for (const item of group.items) {
      total += item.quantity;
    }
  }
  return total;
}

export function getCartDishQuantity(
  cart: CartResponse | null,
  dishId: string,
): number {
  if (!cart) return 0;
  for (const group of cart.restaurants) {
    for (const item of group.items) {
      if (item.dish_id === dishId) {
        return item.quantity;
      }
    }
  }
  return 0;
}

export interface ProxyDeps {
  fetchImpl?: typeof fetch;
  backendUrl?: string;
  timeoutMs?: number;
  nodeEnv?: string;
}

function cleanErrorText(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed || /<!doctype|<html|\bat\s+[\w.<>]+\s*\(|[a-z]:\\/i.test(trimmed)) {
    return fallback;
  }
  return trimmed.slice(0, 300);
}

function errorJson(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
    { status },
  );
}

async function readOptionalJson(request: Request): Promise<unknown | undefined> {
  try {
    const text = await request.text();
    if (!text.trim()) return undefined;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function proxyCommerceRequest(
  request: Request,
  config: {
    backendPath: string;
    method: "GET" | "POST" | "PATCH" | "DELETE";
    includeBody?: boolean;
  },
  deps: ProxyDeps = {},
): Promise<NextResponse> {
  if (config.method !== "GET") {
    const csrfError = rejectCrossSiteIfNeeded(request);
    if (csrfError) {
      return csrfError;
    }
  }

  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return errorJson(401, "UNAUTHORIZED", "Please log in to continue.");
  }

  let body: unknown = undefined;
  if (config.includeBody) {
    body = await readOptionalJson(request);
    if (body === null) {
      return errorJson(400, "INVALID_REQUEST", "Invalid JSON request body.");
    }
  }

  let baseUrl: string;
  try {
    baseUrl = getBackendBaseUrl(deps.backendUrl);
  } catch {
    return errorJson(
      503,
      "BACKEND_UNAVAILABLE",
      "Backend service is not configured. Please try again later.",
    );
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? BACKEND_TIMEOUT_MS;

  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetchImpl(`${baseUrl}${config.backendPath}`, {
      method: config.method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = contentType.toLowerCase().includes("application/json");

    if (!response.ok) {
      if (response.status === 401) {
        const res = errorJson(
          401,
          "UNAUTHORIZED",
          "Your session has expired. Please log in again.",
        );
        clearSessionCookie(res, deps.nodeEnv);
        return res;
      }

      if (isJson) {
        const rawErr = (await response.json()) as {
          code?: unknown;
          error?: unknown;
          message?: unknown;
        };
        const code =
          typeof rawErr.code === "string" && SAFE_COMMERCE_ERROR_CODES.has(rawErr.code)
            ? rawErr.code
            : typeof rawErr.error === "object" &&
                rawErr.error !== null &&
                typeof (rawErr.error as { code?: unknown }).code === "string" &&
                SAFE_COMMERCE_ERROR_CODES.has((rawErr.error as { code: string }).code)
              ? (rawErr.error as { code: string }).code
              : null;

        if (code) {
          const msgSource =
            typeof rawErr.error === "string"
              ? rawErr.error
              : typeof rawErr.error === "object" &&
                  rawErr.error !== null &&
                  typeof (rawErr.error as { message?: unknown }).message === "string"
                ? (rawErr.error as { message: string }).message
                : rawErr.message;
          return errorJson(
            response.status,
            code,
            cleanErrorText(msgSource, "This action could not be completed."),
          );
        }
      }

      if (response.status === 503) {
        return errorJson(
          503,
          "BACKEND_UNAVAILABLE",
          "The ordering server is temporarily unavailable. Please try again shortly.",
        );
      }

      return errorJson(
        response.status >= 400 && response.status < 600 ? response.status : 502,
        "REQUEST_FAILED",
        "Something went wrong. Please try again.",
      );
    }

    if (!isJson) {
      return errorJson(
        502,
        "BACKEND_UNAVAILABLE",
        "Received an unexpected response from the server. Please try again.",
      );
    }

    const data = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch {
    return errorJson(
      503,
      "BACKEND_UNAVAILABLE",
      "Could not reach the server. Please try again shortly.",
    );
  }
}
