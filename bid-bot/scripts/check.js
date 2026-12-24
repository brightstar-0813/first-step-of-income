#!/usr/bin/env node
// Syntax-check every tracked .js file (`node --check`). Replaces the hand-kept list in
// package.json, which silently skipped new files.
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function listJs() {
  try {
    return execFileSync("git", ["ls-files", "*.js"], { encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    const out = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".js")) out.push(p);
      }
    };
    walk(".");
    return out;
  }
}

function check(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--check", file], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ file, ok: code === 0, err }));
  });
}

const files = listJs();
const results = [];
const queue = [...files];
const workers = Array.from({ length: 8 }, async () => {
  while (queue.length) results.push(await check(queue.shift()));
});
await Promise.all(workers);
const bad = results.filter((r) => !r.ok);
for (const r of bad) process.stderr.write(`\n✖ ${r.file}\n${r.err}`);
console.log(`node --check: ${results.length - bad.length}/${results.length} files OK`);
process.exit(bad.length ? 1 : 0);
