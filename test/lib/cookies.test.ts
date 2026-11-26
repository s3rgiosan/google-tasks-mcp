import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieHeader, readCookie } from "../../src/lib/cookies.ts";

test("readCookie finds one cookie among several", () => {
  assert.equal(readCookie("a=1; __Host-x=two; b=3", "__Host-x"), "two");
  assert.equal(readCookie("a=1", "__Host-x"), null);
  assert.equal(readCookie(null, "a"), null);
});

test("cookieHeader builds a host-only, secure, HttpOnly, Lax cookie", () => {
  assert.equal(cookieHeader("__Host-x", "v", 600), "__Host-x=v; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600");
});
