import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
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

test("installed packages stay out of history, and a lock left by a killed save is cleared at start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "world-"));
  try {
    openWorld(dir, seed);
    mkdirSync(join(dir, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    writeFileSync(join(dir, "ui", "notes.html"), "<h1>Notes</h1>");
    writeFileSync(join(dir, ".git", "index.lock"), "");
    const world = openWorld(dir, seed);
    await world.commit("v2 notes.html: notes");
    assert.deepEqual(world.screens().map((s) => s.file), ["home.html", "notes.html"]);
    assert.ok(!world.tree().some((p) => p.startsWith("node_modules/")));
    assert.equal(execFileSync("git", ["ls-files", "node_modules"], { cwd: dir, encoding: "utf8" }), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a screen's version gets its own commit even when an earlier save already took its changes", async () => {
  const world = openWorld(mkdtempSync(join(tmpdir(), "monad-race-")), seed);
  writeFileSync(world.path("ui", "home.html"), "<main><h1>Tide tables</h1></main>");
  world.commit("turn: something else");               // queued first, it saves the new page
  await world.commit("v7 home.html: show the tides");   // and the screen's own commit still lands
  const v7 = world.screens().find((s) => s.v === 7);
  assert.ok(v7, "v7 is in the history");
  assert.match(world.fileAt(v7.commit, "home.html"), /Tide tables/);
});
