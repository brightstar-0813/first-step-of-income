// The default ATS password must come from the gitignored .env (ATS_PASSWORD), never from source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  personToAtsCredentials,
  setDefaultAtsPasswordForTests,
  loadDefaultAtsPassword
} from "../profiles.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("profiles.js holds no password literal", () => {
  const src = readFileSync(join(root, "profiles.js"), "utf8");
  assert.doesNotMatch(src, /DEFAULT_ATS_PASSWORD\s*=\s*"[^"]+"/);
  assert.doesNotMatch(src, /^\s*password:\s*"[^"]+"/m);
});

test("loading without a chrome runtime / .env resolves to an empty default", async () => {
  assert.equal(await loadDefaultAtsPassword({ force: true }), "");
});

test("credentials fall back to the loaded default, a person's own password wins", () => {
  setDefaultAtsPasswordForTests("from-env");
  assert.equal(personToAtsCredentials({ email: "a@b.c" }).password, "from-env");
  assert.equal(personToAtsCredentials({ email: "a@b.c", password: "own" }).password, "own");
  setDefaultAtsPasswordForTests("");
});
