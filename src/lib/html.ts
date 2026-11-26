const SECURITY_HEADERS = {
  // form-action stays open: browsers apply it to the redirects after a form post.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

const STYLE =
  "body{font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.25rem;line-height:1.6;color:#1a1a1a}" +
  "code{background:#f2f2f2;padding:.1em .35em;border-radius:.25em;word-break:break-all}" +
  ".row{display:flex;gap:.75rem;margin-top:1.5rem}" +
  "button{font:inherit;padding:.6em 1.2em;border-radius:.4em;border:1px solid #999;background:#fff;cursor:pointer}" +
  "button.primary{background:#1a1a1a;color:#fff;border-color:#1a1a1a}";

/** Escape text for HTML content and attribute values. */
export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A small HTML page with restrictive security headers. `body` must already be escaped. */
export function htmlPage(body: string, status = 200, headers: Record<string, string> = {}): Response {
  const html =
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>Google Tasks MCP</title><style>${STYLE}</style>${body}</html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS, ...headers },
  });
}
