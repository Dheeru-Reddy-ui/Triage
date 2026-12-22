import { type NextRequest, NextResponse } from "next/server";

/**
 * Sends a visitor with no session cookie to sign-in, remembering where they were going. Only a
 * shortcut: the /app layout still asks the API, which is what decides whether the session is valid.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'nonce-" + nonce + "' 'strict-dynamic'" + (dev ? " 'unsafe-eval'" : ""),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "connect-src 'self'" + (dev ? " ws:" : ""),
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const secure = (response: NextResponse) => {
    response.headers.set("Content-Security-Policy", csp);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "same-origin");
    response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
    return response;
  };
  const signedIn =
    request.cookies.has("triage.session_token") || request.cookies.has("__Secure-triage.session_token");
  if (signedIn || !/^\/(app|approve)(\/|$)/.test(request.nextUrl.pathname))
    return secure(NextResponse.next({ request: { headers } }));
  const url = request.nextUrl.clone();
  url.pathname = "/sign-in";
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
  return secure(NextResponse.redirect(url));
}

export const config = { matcher: ["/((?!api/|v1/|_next/|favicon.ico|icon.svg).*)"] };
