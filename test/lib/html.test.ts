import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, htmlPage } from "../../src/lib/html.ts";

test("escapeHtml neutralizes markup and quotes", () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
});

test("htmlPage sends security headers", () => {
  const res = htmlPage("<h1>Hi</h1>", 418);
  assert.equal(res.status, 418);
  assert.match(res.headers.get("Content-Security-Policy")!, /default-src 'none'/);
  assert.match(res.headers.get("Content-Security-Policy")!, /frame-ancestors 'none'/);
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
});
