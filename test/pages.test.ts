import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAuthHandler, type AuthEnv } from "../src/auth/flow.ts";
import { homePage, PRIVACY_PAGE } from "../src/pages.ts";

const handler = createAuthHandler();
const get = (path: string) => handler.fetch(new Request(`https://worker.test${path}`), {} as AuthEnv);

test("the home page shows the connector URL and links to the privacy policy and terms", async () => {
  const res = await get("/");
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(body, /https:\/\/worker\.test\/mcp/);
  assert.match(body, /href="\/privacy"/);
  assert.match(body, /href="\/terms"/);
});

test("the home page escapes the connector URL", () => {
  assert.doesNotMatch(homePage("<img src=x>"), /<img/);
});

test("/privacy and /terms are public pages with the security headers", async () => {
  for (const [path, heading] of [["/privacy", "<h1>Privacy</h1>"], ["/terms", "<h1>Terms of service</h1>"]] as const) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.ok((await res.text()).includes(heading), path);
    assert.match(res.headers.get("Content-Security-Policy") ?? "", /default-src 'none'/);
  }
});

test("the privacy page has the same text as PRIVACY.md", async () => {
  const words = (text: string) => text.replace(/\s+/g, " ").trim();
  const markdown = await readFile(new URL("../PRIVACY.md", import.meta.url), "utf8");
  const fromMarkdown = markdown.replace(/^(#+|-) /gm, "").replace(/[`<>]/g, "");
  assert.equal(words(PRIVACY_PAGE.replace(/<[^>]+>/g, "")), words(fromMarkdown));
});

test("HEAD answers like GET, without a body, on the public pages only", async () => {
  const head = (path: string) => handler.fetch(new Request(`https://worker.test${path}`, { method: "HEAD" }), {} as AuthEnv);
  for (const path of ["/", "/privacy", "/terms", "/health"]) {
    const res = await head(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("Content-Type"), (await get(path)).headers.get("Content-Type"), path);
    assert.equal(await res.text(), "", path);
  }
  assert.equal((await head("/authorize")).status, 404);
});
