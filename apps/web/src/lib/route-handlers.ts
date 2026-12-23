import { NextResponse } from "next/server";
import { callBackend } from "./backend";
import { rejectCrossSiteIfNeeded } from "./csrf";
import {
  changePasswordPayloadSchema,
  loginPayloadSchema,
  profileUpdatePayloadSchema,
  sanitizeUser,
  signupPayloadSchema,
} from "./schemas";
import {
  clearSessionCookie,
  getSessionTokenFromRequest,
  setSessionCookie,
} from "./session";

export interface RouteHandlerDeps {
  fetchImpl?: typeof fetch;
  backendUrl?: string;
  timeoutMs?: number;
  nodeEnv?: string;
}

async function readJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function errorResponse(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function handleSignupRequest(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const body = await readJsonBody(request);
  const parsed = signupPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Please check the signup details and try again.",
    );
  }

  const result = await callBackend<{ token?: unknown; user?: unknown }>(
    "/api/auth/signup",
    {
      method: "POST",
      body: parsed.data,
      fetchImpl: deps.fetchImpl,
      backendUrl: deps.backendUrl,
      timeoutMs: deps.timeoutMs,
    },
  );

  if (!result.ok) {
    return errorResponse(result.status, result.error.code, result.error.message);
  }

  const token = typeof result.data.token === "string" ? result.data.token : null;
  const user = sanitizeUser(result.data.user);
  if (!token || !user) {
    return errorResponse(
      502,
      "BACKEND_UNAVAILABLE",
      "Could not complete signup. Please try again.",
    );
  }

  // Never include the API token in the JSON body sent to the browser.
  const res = NextResponse.json({ user }, { status: 201 });
  setSessionCookie(res, token, deps.nodeEnv);
  return res;
}

export async function handleLoginRequest(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const body = await readJsonBody(request);
  const parsed = loginPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Enter a valid email and password.",
    );
  }

  const result = await callBackend<{ token?: unknown; user?: unknown }>(
    "/api/auth/login",
    {
      method: "POST",
      body: parsed.data,
      fetchImpl: deps.fetchImpl,
      backendUrl: deps.backendUrl,
      timeoutMs: deps.timeoutMs,
    },
  );

  if (!result.ok) {
    return errorResponse(result.status, result.error.code, result.error.message);
  }

  const token = typeof result.data.token === "string" ? result.data.token : null;
  const user = sanitizeUser(result.data.user);
  if (!token || !user) {
    return errorResponse(
      502,
      "BACKEND_UNAVAILABLE",
      "Could not complete login. Please try again.",
    );
  }

  // Never include the API token in the JSON body sent to the browser.
  const res = NextResponse.json({ user }, { status: 200 });
  setSessionCookie(res, token, deps.nodeEnv);
  return res;
}

export async function handleLogoutRequest(
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const res = NextResponse.json({ ok: true }, { status: 200 });
  clearSessionCookie(res, deps.nodeEnv);
  return res;
}

export async function handleGetProfileRequest(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return errorResponse(401, "UNAUTHORIZED", "Please log in to continue.");
  }

  const result = await callBackend<{ user?: unknown; city_centre?: unknown }>(
    "/api/profile",
    {
      method: "GET",
      token,
      fetchImpl: deps.fetchImpl,
      backendUrl: deps.backendUrl,
      timeoutMs: deps.timeoutMs,
    },
  );

  if (!result.ok) {
    const res = errorResponse(result.status, result.error.code, result.error.message);
    if (result.status === 401) {
      clearSessionCookie(res, deps.nodeEnv);
    }
    return res;
  }

  const user = sanitizeUser(result.data.user);
  if (!user) {
    return errorResponse(
      502,
      "BACKEND_UNAVAILABLE",
      "Could not load your profile. Please try again.",
    );
  }

  const rawCentre = result.data.city_centre;
  const city_centre =
    typeof rawCentre === "object" &&
    rawCentre !== null &&
    typeof (rawCentre as { lat?: unknown }).lat === "number" &&
    Number.isFinite((rawCentre as { lat: number }).lat) &&
    typeof (rawCentre as { lng?: unknown }).lng === "number" &&
    Number.isFinite((rawCentre as { lng: number }).lng)
      ? {
          lat: (rawCentre as { lat: number }).lat,
          lng: (rawCentre as { lng: number }).lng,
        }
      : null;

  return NextResponse.json({ user, city_centre }, { status: 200 });
}

export async function handleUpdateProfileRequest(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return errorResponse(401, "UNAUTHORIZED", "Please log in to continue.");
  }

  const body = await readJsonBody(request);
  const parsed = profileUpdatePayloadSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Please check your profile details and try again.",
    );
  }

  const result = await callBackend<{ user?: unknown }>("/api/profile", {
    method: "PUT",
    body: parsed.data,
    token,
    fetchImpl: deps.fetchImpl,
    backendUrl: deps.backendUrl,
    timeoutMs: deps.timeoutMs,
  });

  if (!result.ok) {
    const res = errorResponse(result.status, result.error.code, result.error.message);
    if (result.status === 401) {
      clearSessionCookie(res, deps.nodeEnv);
    }
    return res;
  }

  const user = sanitizeUser(result.data.user);
  if (!user) {
    return errorResponse(
      502,
      "BACKEND_UNAVAILABLE",
      "Could not save your profile. Please try again.",
    );
  }

  return NextResponse.json({ user }, { status: 200 });
}

export async function handleChangePasswordRequest(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<NextResponse> {
  const csrfBlocked = rejectCrossSiteIfNeeded(request);
  if (csrfBlocked) {
    return csrfBlocked;
  }

  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return errorResponse(401, "UNAUTHORIZED", "Please log in to continue.");
  }

  const body = await readJsonBody(request);
  const parsed = changePasswordPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Please check your password details and try again.",
    );
  }

  if (parsed.data.new_password === parsed.data.current_password) {
    return errorResponse(
      400,
      "SAME_PASSWORD",
      "New password must be different from your current password.",
    );
  }

  const result = await callBackend<{
    ok?: unknown;
    revoked_other_tokens?: unknown;
  }>("/api/auth/change-password", {
    method: "POST",
    body: parsed.data,
    token,
    fetchImpl: deps.fetchImpl,
    backendUrl: deps.backendUrl,
    timeoutMs: deps.timeoutMs,
  });

  if (!result.ok) {
    const res = errorResponse(result.status, result.error.code, result.error.message);
    // Only clear the session cookie when the bearer token itself is rejected (401),
    // never on 403 INVALID_CURRENT_PASSWORD or 400 SAME_PASSWORD.
    if (result.status === 401) {
      clearSessionCookie(res, deps.nodeEnv);
    }
    return res;
  }

  const revoked =
    typeof result.data.revoked_other_tokens === "number" &&
    Number.isFinite(result.data.revoked_other_tokens)
      ? result.data.revoked_other_tokens
      : 0;

  return NextResponse.json(
    { ok: true, revoked_other_tokens: revoked },
    { status: 200 },
  );
}
