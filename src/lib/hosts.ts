/**
 * Exact allowlists for OAuth redirect URIs and browser Origins. The entry "loopback" allows
 * http on localhost or 127.0.0.1 at any port, for local tools such as MCP Inspector.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Parse a comma-separated list, trimming entries and dropping blanks. */
export function parseList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Whether a redirect URI equals one listed URI character for character, or is loopback when allowed. */
export function isAllowedRedirectUri(uri: string, allowed: string[]): boolean {
  return allowed.includes(uri) || (allowed.includes("loopback") && isLoopback(uri));
}

/** Whether a browser Origin header equals one listed origin, or is loopback when allowed. */
export function isAllowedOrigin(origin: string, allowed: string[]): boolean {
  return allowed.includes(origin) || (allowed.includes("loopback") && isLoopback(origin));
}

function isLoopback(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}
