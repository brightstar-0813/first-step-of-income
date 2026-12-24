#!/usr/bin/env node
/**
 * Person data lives in people/<id>/ folders (gitignored; layout in scripts/people-lib.js),
 * and people/index.js is generated from them. On a fresh clone people/ is missing, so this
 * copies the committed people.example/ tree first (never over real data), then builds
 * people/index.js. Old single-file layouts (people/<id>.js, no order.json) are left alone
 * with a hint to run `npm run people -- migrate`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex } from "./people-lib.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "people");
const source = path.join(root, "people.example");
const hasOrder = fs.existsSync(path.join(target, "order.json"));
const hasIndex = fs.existsSync(path.join(target, "index.js"));

if (!hasOrder && hasIndex) {
  console.warn("setup-people: people/ uses the old one-file layout — run `npm run people -- migrate`");
  process.exit(0);
}
if (!hasOrder) {
  fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: false });
  console.log("setup-people: people/ created from people.example/ (example data only)");
}
try {
  await buildIndex(root);
} catch (err) {
  console.error(`setup-people: ${err.message}`);
  process.exit(1);
}
