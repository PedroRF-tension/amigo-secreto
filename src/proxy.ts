import { NextResponse, type NextRequest } from "next/server";

// Kept in sync with src/lib/admin/session.ts; the proxy must not import server-only DB code.
const ADMIN_COOKIE = "as_admin";

const isDev = process.env.NODE_ENV !== "production";

/** Reached by Meta or by health checks, which never have a session. /whatsapp is the static template banner. */
const PUBLIC_PATHS = ["/entrar", "/api/health", "/api/whatsapp", "/whatsapp"];

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  // Only a quick redirect: requireAdmin() makes the real check against the database.
  const response =
    !isPublic && !request.cookies.has(ADMIN_COOKIE)
      ? NextResponse.redirect(new URL("/entrar", request.url))
      : NextResponse.next();

  response.headers.set("Content-Security-Policy", CSP);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (!isDev) response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)"],
};
