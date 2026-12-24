import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "content/autofill.js"), "utf8");
const m = /\/\/ @pure-begin degree-level[^\n]*\n([\s\S]*?)\/\/ @pure-end degree-level/.exec(src);
assert.ok(m, "degree-level block not found in content/autofill.js");
const sb = {};
vm.runInNewContext(`${m[1]}\nthis.fn = degreeLevelCandidates;`, sb);
const fn = sb.fn;

test("bachelor degrees map to the Bachelor level, not Other", () => {
  for (const d of ["Bachelor of Science in Computer Science", "B.S. Computer Science", "BSc Physics", "Bachelor's", "B.Tech in IT", "BA, Economics"]) {
    const out = fn(d);
    assert.ok(out.includes("Bachelor's Degree"), d);
    assert.ok(!out.includes("Other"), d);
  }
});

test("master, doctorate and associate levels", () => {
  assert.ok(fn("Master of Science in Data Science").includes("Master's Degree"));
  assert.ok(fn("MBA").includes("Master's Degree"));
  assert.ok(fn("M.S. Computer Engineering").includes("Master's Degree"));
  assert.ok(fn("Ph.D. in Chemistry").includes("Doctorate"));
  assert.ok(fn("Associate of Applied Science").includes("Associate's Degree"));
});

test("unknown or empty degree gives no level", () => {
  assert.equal(fn("").length, 0);
  assert.equal(fn("Certificate in Project Management").length, 0);
  assert.equal(fn("Business studies").length, 0);
});
