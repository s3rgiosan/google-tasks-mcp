/**
 * Checks that run before OAuthProvider sees a request, so they also cover the endpoints the
 * library answers itself (/token, /register).
 */
import { isAllowedOrigin, parseList } from "./lib/hosts.js";

export interface GuardEnv {
  /** Comma-separated origins (such as https://claude.ai) whose browser may call /mcp. */
  ALLOWED_ORIGINS: string;
  /** Workers Rate Limit binding for the OAuth endpoints. */
  AUTH_RATE_LIMITER: Pick<RateLimit, "limit">;
}

/** Endpoints anyone can reach without a token. */
const RATE_LIMITED_PATHS = new Set(["/authorize", "/token", "/register"]);

export async function guard(request: Request, env: GuardEnv, next: () => Promise<Response>): Promise<Response> {
  const { pathname } = new URL(request.url);

  // OAuthProvider sends every path that starts with /mcp to the MCP handler. Only /mcp is real.
  if (pathname.startsWith("/mcp") && pathname !== "/mcp") {
    return new Response("Not found", { status: 404 });
  }

  if (pathname === "/mcp") {
    // Claude calls /mcp from its servers, with no Origin. A web page on another site sends one.
    const origin = request.headers.get("Origin");
    if (origin !== null && !isAllowedOrigin(origin, parseList(env.ALLOWED_ORIGINS))) {
      return new Response("Origin not allowed", { status: 403 });
    }
  }

  if (RATE_LIMITED_PATHS.has(pathname)) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.AUTH_RATE_LIMITER.limit({ key: `${ip} ${pathname}` });
    if (!success) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
  }

  return next();
}
