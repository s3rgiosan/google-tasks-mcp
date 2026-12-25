import { test } from "node:test";
import assert from "node:assert/strict";
import { randomToken, safeEqual, seal, unseal } from "../../src/lib/crypto.ts";

const SECRET = "test-secret-with-enough-entropy-0123456789";
const NOW = Date.UTC(2026, 0, 1);

test("unseal returns what seal stored", async () => {
  const token = await seal({ a: 1, b: "two" }, SECRET, "auth", 600, NOW);
  assert.deepEqual(await unseal(token, SECRET, "auth", NOW + 1000), { a: 1, b: "two" });
});

test("unseal rejects a tampered token", async () => {
  const token = await seal({ a: 1 }, SECRET, "auth", 600, NOW);
  const flipped = token.slice(0, -2) + (token.at(-2) === "A" ? "B" : "A") + token.at(-1);
  assert.equal(await unseal(flipped, SECRET, "auth", NOW), null);
});

test("unseal rejects another secret or another purpose", async () => {
  const token = await seal({ a: 1 }, SECRET, "auth", 600, NOW);
  assert.equal(await unseal(token, SECRET + "x", "auth", NOW), null);
  assert.equal(await unseal(token, SECRET, "other", NOW), null);
});

test("unseal rejects an expired token", async () => {
  const token = await seal({ a: 1 }, SECRET, "auth", 600, NOW);
  assert.equal(await unseal(token, SECRET, "auth", NOW + 600_001), null);
});

test("unseal rejects garbage", async () => {
  assert.equal(await unseal("not-a-token", SECRET, "auth", NOW), null);
  assert.equal(await unseal("", SECRET, "auth", NOW), null);
});

test("seal refuses a short secret", async () => {
  await assert.rejects(seal({}, "short", "auth", 600, NOW), /SESSION_SECRET/);
});

test("safeEqual compares strings", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});

test("randomToken returns distinct url-safe tokens", () => {
  const a = randomToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, randomToken());
});

test("unseal rejects a token at the exact moment it expires", async () => {
  const token = await seal({ a: 1 }, SECRET, "auth", 600, NOW);
  assert.deepEqual(await unseal(token, SECRET, "auth", NOW + 599_999), { a: 1 });
  assert.equal(await unseal(token, SECRET, "auth", NOW + 600_000), null);
});
