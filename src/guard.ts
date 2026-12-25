/**
 * Checks that run before OAuthProvider sees a request, so they also cover the endpoints the
 * library answers itself (/token, /register).
 */
import { isAllowedOrigin, isAllowedRedirectUri, parseList } from "./lib/hosts.js";

export interface GuardEnv {
  /** Comma-separated origins (such as https://claude.ai) whose browser may call /mcp. */
  ALLOWED_ORIGINS: string;
  /** Comma-separated redirect URIs that MCP clients may use, matched exactly. */
  ALLOWED_REDIRECT_URIS: string;
  /** "true" turns Dynamic Client Registration on. Anything else, or no value, leaves it off. */
  ALLOW_DCR: string;
  /** Workers Rate Limit binding for the OAuth endpoints. */
  AUTH_RATE_LIMITER: Pick<RateLimit, "limit">;
}

export interface GuardDeps {
  /** Takes one registration from the daily budget; false when it is used up. */
  takeRegistration: () => Promise<boolean>;
}

/** Endpoints anyone can reach without a token. */
const RATE_LIMITED_PATHS = new Set(["/authorize", "/callback", "/token", "/register"]);

/** The library's own limit for a registration body. */
const MAX_REGISTRATION_BYTES = 1024 * 1024;

export async function guard(
  request: Request,
  env: GuardEnv,
  next: (request: Request) => Promise<Response>,
  deps: GuardDeps,
): Promise<Response> {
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

  if (pathname === "/register" && !isDcrEnabled(env)) {
    return new Response("Not found", { status: 404 });
  }

  if (RATE_LIMITED_PATHS.has(pathname)) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.AUTH_RATE_LIMITER.limit({ key: `${rateLimitClient(ip)} ${pathname}` });
    if (!success) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
  }

  // Each registration is a KV write, so only clients that could finish a sign-in get one, and
  // only up to a daily budget.
  if (pathname === "/register" && request.method === "POST") {
    const refusal = await checkRegistration(request, parseList(env.ALLOWED_REDIRECT_URIS));
    if (refusal) return refusal;
    const withinBudget = await deps.takeRegistration();
    if (!withinBudget) {
      return Response.json(
        { error: "temporarily_unavailable", error_description: "Too many client registrations today. Try again tomorrow." },
        { status: 429 },
      );
    }
  }

  return next(request);
}

export function isDcrEnabled(env: Pick<GuardEnv, "ALLOW_DCR">): boolean {
  return env.ALLOW_DCR?.trim().toLowerCase() === "true";
}

/**
 * The client a rate limit counts: an IPv4 address, or the /64 network of an IPv6 address, since
 * one host usually controls its whole /64.
 */
export function rateLimitClient(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const groups = head === "" ? [] : head.split(":");
  if (tail !== undefined) {
    const tailGroups = tail === "" ? [] : tail.split(":");
    while (groups.length + tailGroups.length < 8) groups.push("0");
    groups.push(...tailGroups);
  }
  const network = groups.slice(0, 4).map((group) => group.toLowerCase().replace(/^0+(?=.)/, ""));
  return `${network.join(":")}::/64`;
}

/** A 400 when the registration names a redirect URI outside the allowlist, else null. */
async function checkRegistration(request: Request, allowedUris: string[]): Promise<Response | null> {
  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (declaredLength > MAX_REGISTRATION_BYTES) return registrationError("invalid_request", "The body is too large.", 413);
  let uris: unknown;
  try {
    // A clone, so the library still reads the original body.
    const text = await request.clone().text();
    if (text.length > MAX_REGISTRATION_BYTES) return registrationError("invalid_request", "The body is too large.", 413);
    uris = (JSON.parse(text) as { redirect_uris?: unknown }).redirect_uris;
  } catch {
    return registrationError("invalid_client_metadata", "The body must be JSON client metadata.");
  }
  const allAllowed =
    Array.isArray(uris) && uris.length > 0 && uris.every((uri) => typeof uri === "string" && isAllowedRedirectUri(uri, allowedUris));
  return allAllowed ? null : registrationError("invalid_redirect_uri", "This server only registers clients with approved redirect URIs.");
}

function registrationError(error: string, description: string, status = 400): Response {
  return Response.json({ error, error_description: description }, { status });
}
