import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin already-applied[^\n]*\n([\s\S]*?)\/\/ @pure-end already-applied/.exec(src);
assert.ok(m, "already-applied block not found in content/autofill.js");
const sandbox = { URL };
vm.runInNewContext(
  `${m[1]}\nthis.re = ALREADY_APPLIED_RE; this.fromUrl = alreadyAppliedFromUrl;`,
  sandbox
);
const { re, fromUrl } = sandbox;

test("Lever /already-received URL is already applied", () => {
  assert.equal(fromUrl("https://jobs.lever.co/acme/1a2b3c4d-0000/already-received?ms=1764400000000"), true);
  assert.equal(fromUrl("https://jobs.eu.lever.co/acme/1a2b3c4d-0000/already-received"), true);
});

test("Lever form / thanks pages and other hosts are not", () => {
  assert.equal(fromUrl("https://jobs.lever.co/acme/1a2b3c4d-0000/apply"), false);
  assert.equal(fromUrl("https://jobs.lever.co/acme/1a2b3c4d-0000/thanks"), false);
  assert.equal(fromUrl("https://example.com/acme/1/already-received"), false);
  assert.equal(fromUrl(""), false);
  assert.equal(fromUrl("not a url"), false);
});

test("Lever already-received copy matches the already-applied text", () => {
  assert.match("Application already received", re);
  assert.match(
    "Your application was already submitted. Thank you for your continued interest in Acme! We received your previous application on 11/20/2026.",
    re
  );
  assert.match("We received your previous application on November 20, 2026.", re);
});

test("existing phrases still match; a normal confirmation does not", () => {
  assert.match("You've already applied to this job", re);
  assert.match("We have your application on file", re);
  assert.doesNotMatch("Application submitted! Thank you for applying.", re);
  assert.doesNotMatch("We received your application and will be in touch.", re);
});
