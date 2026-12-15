import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWorld } from "../src/world.js";

/** Run fn as on a network volume that accepts chmod and ignores it. */
function chmodIgnored(fn) {
  const real = fs.chmodSync;
  fs.chmodSync = () => {};
  syncBuiltinESMExports();
  try { return fn(); } finally { fs.chmodSync = real; syncBuiltinESMExports(); }
}

const seed = join(import.meta.dirname, "..", "src", "seed");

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

test("a screen stays in the history however many turn commits come after it", async () => {
  const world = openWorld(mkdtempSync(join(tmpdir(), "monad-many-")), seed);
  writeFileSync(world.path("ui", "home.html"), "<main><h1>First</h1></main>");
  await world.commit("v2 home.html: first");
  const when = Math.floor(Date.now() / 1000);
  const stream = Array.from({ length: 501 }, (_, i) => `commit refs/heads/main\ncommitter m <m@x> ${when} +0000\ndata 8\nturn: ${String(i).padStart(2, "0").slice(-2)}\n${i ? "" : "from refs/heads/main^0\n"}\n`).join("");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: world.dir, input: stream });
  assert.deepEqual(world.screens().map((s) => s.v), [1, 2], "the seed's v1 and v2, under 501 turn commits");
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
