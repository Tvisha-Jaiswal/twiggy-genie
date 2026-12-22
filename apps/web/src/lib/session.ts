import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "twiggy_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days (matches backend token TTL)

export function getSessionCookieOptions(
  nodeEnv: string | undefined = process.env.NODE_ENV,
) {
  return {
    httpOnly: true,
    secure: nodeEnv === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function setSessionCookie(
  res: NextResponse,
  token: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  res.cookies.set(SESSION_COOKIE_NAME, token, getSessionCookieOptions(nodeEnv));
}

export function clearSessionCookie(
  res: NextResponse,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    ...getSessionCookieOptions(nodeEnv),
    maxAge: 0,
  });
}

export async function getSessionTokenFromCookies(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(SESSION_COOKIE_NAME)?.value?.trim();
  return value && value.length > 0 ? value : null;
}

export function getSessionTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = decodeURIComponent(part.slice(eqIndex + 1).trim());
      return value.length > 0 ? value : null;
    }
  }

  return null;
}
