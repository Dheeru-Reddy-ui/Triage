import { type NextRequest, NextResponse } from "next/server";

/**
 * Sends a visitor with no session cookie to sign-in, remembering where they were going. Only a
 * shortcut: the /app layout still asks the API, which is what decides whether the session is valid.
 */
export function proxy(request: NextRequest) {
  const signedIn =
    request.cookies.has("triage.session_token") || request.cookies.has("__Secure-triage.session_token");
  if (signedIn) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = "/sign-in";
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/app/:path*", "/approve/:path*"] };
