// The Claude bridge runs as installed, with Monad's patch on top (patches/pi-claude-bridge.patch,
// applied by postinstall). Driving it needs a real Claude, so this checks the patch is there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = dirname(createRequire(import.meta.url).resolve("pi-claude-bridge/package.json"));
const source = readFileSync(join(root, "src/index.ts"), "utf8");

test("the installed bridge carries Monad's patch, and a query with no session never waits to rest", () => {
  assert.match(source, /const rest = \(ready\?: Promise<void>\) =>/, "the patch is applied");
  // rest() does nothing without a session; set anyway, it kept the prompt stream open and the query never ended
  assert.match(source, /queryCtx\.rest = piSessionId == null \? null : rest;/);
});
