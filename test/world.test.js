import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openWorld } from "../src/world.js";

/** Run fn as on a network volume that accepts chmod and ignores it. */
function chmodIgnored(fn) {
  const real = fs.chmodSync;
  fs.chmodSync = () => {};
  syncBuiltinESMExports();
  try { return fn(); } finally { fs.chmodSync = real; syncBuiltinESMExports(); }
}

const seed = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "seed");

test("a world whose first start died before its first commit is finished on the next start", () => {
  const dir = mkdtempSync(join(tmpdir(), "world-"));
  try {
    const first = openWorld(dir, seed);
    assert.equal(statSync(first.path("mind", "shadcn.md")).mode & 0o777, 0o644);
    // Fake the crash seen on a network volume: history gone, a seed file left unreadable.
    rmSync(join(dir, ".git"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    chmodSync(join(dir, "mind", "shadcn.md"), 0o200);
    const world = chmodIgnored(() => openWorld(dir, seed));
    assert.deepEqual(world.screens().map((s) => s.file), ["home.html"]);
    assert.ok(world.tree().includes("mind/shadcn.md"));
    assert.equal(statSync(world.path("mind", "shadcn.md")).mode & 0o777, 0o644, "the broken seed file is written again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
