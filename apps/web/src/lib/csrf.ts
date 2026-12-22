import { NextResponse } from "next/server";

const STATE_CHANGING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export function isSameOriginRequest(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (!STATE_CHANGING_METHODS.has(method)) {
    return true;
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      const reqUrl = new URL(request.url);
      const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
      const hostHeader = forwardedHost || request.headers.get("host")?.trim() || reqUrl.host;
      if (originUrl.host.toLowerCase() !== hostHeader.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

export function rejectCrossSiteIfNeeded(request: Request): NextResponse | null {
  if (isSameOriginRequest(request)) {
    return null;
  }

  return NextResponse.json(
    {
      error: {
        code: "FORBIDDEN_ORIGIN",
        message: "Cross-site requests are not allowed.",
      },
    },
    { status: 403 },
  );
}
