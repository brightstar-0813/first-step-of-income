import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { applyNoWordSplit, NO_WORD_SPLIT_CSS, stripWordSplitChars } from "../pdf-word-split.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("soft hyphens and zero-width spaces are removed (no break points inside words)", () => {
  const raw = "Kuber­netes plat&shy;form micro&#173;services data​bricks pipe&#x200B;lines";
  assert.equal(stripWordSplitChars(raw), "Kubernetes platform microservices databricks pipelines");
});

test("no-split style goes last in <head>; body text stays justified", () => {
  const html = "<html><head><style>p{text-align:justify;hyphens:manual}</style></head><body><p>x</p></body></html>";
  const out = applyNoWordSplit(html);
  const styleAt = out.indexOf("data-bb-no-word-split");
  assert.ok(styleAt > out.indexOf("hyphens:manual") && styleAt < out.indexOf("</head>"));
  assert.match(NO_WORD_SPLIT_CSS, /hyphens: none !important/);
  assert.match(NO_WORD_SPLIT_CSS, /word-break: normal !important/);
  assert.match(NO_WORD_SPLIT_CSS, /overflow-wrap: normal !important/);
  assert.doesNotMatch(NO_WORD_SPLIT_CSS, /text-align/);
  assert.match(out, /text-align:justify/);
});

test("idempotent, and works without <head> or <body>", () => {
  const once = applyNoWordSplit("<html><head></head><body><p>a</p></body></html>");
  assert.equal(applyNoWordSplit(once), once);
  assert.match(applyNoWordSplit("<body><p>a</p></body>"), /^<style data-bb-no-word-split>[\s\S]*<\/style><body>/);
  assert.match(applyNoWordSplit("<p>a</p>"), /^<style data-bb-no-word-split>/);
});

test("resume template and cover letter CSS never enable hyphenation", () => {
  const shared = readFileSync(join(root, "templates/shared.js"), "utf8");
  assert.doesNotMatch(shared, /hyphens:\s*(manual|auto)/);
  const bg = readFileSync(join(root, "pdf-render.js"), "utf8");
  assert.match(bg, /htmlToPdfBase64Once\(applyNoWordSplit\(html\)\)/);
});
