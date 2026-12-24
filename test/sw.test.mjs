import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);

test("the service worker precaches every script, and only files that exist", () => {
  const list = /const SHELL = (\[[^\]]*\])/.exec(readFileSync(new URL("sw.js", root), "utf8"))[1];
  const shell = JSON.parse(list.replace(/,\s*\]$/, "]"));
  // One missing file makes the whole installation fail.
  for (const f of shell) assert.ok(f === "./" || existsSync(new URL(f, root)), `${f} does not exist`);
  for (const f of readdirSync(new URL("js/", root))) assert.ok(shell.includes(`js/${f}`), `js/${f} is not precached`);
});
