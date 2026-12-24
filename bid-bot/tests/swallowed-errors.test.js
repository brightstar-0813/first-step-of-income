import assert from "node:assert/strict";
import test from "node:test";
import {
  noteSwallowed,
  getSwallowedErrors,
  clearSwallowedErrors,
  installSwallowedErrorHook
} from "../swallowed-errors.js";

test("records message and catch site, counts per site", () => {
  clearSwallowedErrors();
  for (let i = 0; i < 3; i++) {
    try {
      throw new Error("tab closed");
    } catch (err) {
      noteSwallowed(err);
    }
  }
  const out = getSwallowedErrors();
  assert.equal(out.total, 3);
  assert.equal(out.sites.length, 1);
  assert.match(out.sites[0].site, /swallowed-errors\.test\.js:\d+/);
  assert.equal(out.recent.at(-1).message, "tab closed");
});

test("ring buffer is bounded and non-Error values are fine", () => {
  clearSwallowedErrors();
  for (let i = 0; i < 500; i++) noteSwallowed(i % 2 ? "str" : undefined);
  assert.equal(getSwallowedErrors({ limit: 1000 }).recent.length, 200);
  assert.equal(getSwallowedErrors().total, 500);
});

test("hook is optional-call safe when not installed", () => {
  const ctx = {};
  assert.doesNotThrow(() => ctx.__bbSwallow?.(new Error("x")));
  installSwallowedErrorHook(ctx);
  assert.equal(typeof ctx.__bbSwallow, "function");
});
