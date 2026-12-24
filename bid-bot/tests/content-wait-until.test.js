import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../content/autofill.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function extract(name) {
  const re = new RegExp(`\\n  (async )?function ${name}\\(`);
  const m = re.exec(src);
  assert.ok(m, `${name} not found`);
  const end = src.indexOf("\n  }\n", m.index + 1);
  return src.slice(m.index + 1, end + 4);
}

const { waitUntil } = new Function(`${extract("sleep")}\n${extract("waitUntil")}\nreturn { waitUntil };`)();

test("waitUntil returns the truthy value as soon as the signal shows", async () => {
  let n = 0;
  const t0 = Date.now();
  const v = await waitUntil(() => (++n >= 3 ? "seen" : 0), 2000, 10);
  assert.equal(v, "seen");
  assert.ok(Date.now() - t0 < 500);
});

test("waitUntil gives up after timeoutMs (never waits longer)", async () => {
  const t0 = Date.now();
  assert.equal(await waitUntil(() => false, 120, 30), null);
  const took = Date.now() - t0;
  assert.ok(took >= 100 && took < 400, `took ${took}`);
});

test("waitUntil treats a throwing predicate as not-yet", async () => {
  let n = 0;
  const v = await waitUntil(() => {
    n += 1;
    if (n < 2) throw new Error("not rendered");
    return true;
  }, 500, 5);
  assert.equal(v, true);
});

test("signal-based waits replace the fixed sleeps at the four converted sites", () => {
  assert.match(src, /await waitUntil\(\(\) => collectFileInputs\(\)\.length > 0, 500\)/);
  assert.match(src, /await waitUntil\(\(\) => zoneShowsExpectedFile\(zone, file\.name\), 1500\)/);
  assert.match(src, /collectHistoryGroups\(headingScope, sectionKind\)\.length > before, 550/);
  assert.match(src, /const modalOptShown = await waitUntil\(/);
});
