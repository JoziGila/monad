// Handover: a new version of Monad takes over only after this one has checked it. The judge is
// always the running version's checks/, never the candidate's own, so a change can't lower its bar.

import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkout, HANDOVER } from "../boot.js";

const run = promisify(execFile);

/** Check commit `sha` of the world's clone; if it passes, hand over at the end of the turn. */
export async function promote({ world, root, sha, whenIdle }) {
  let candidate;
  try {
    candidate = checkout(world.dir, sha, join(root, "node_modules"));
    const { NODE_TEST_CONTEXT, ...env } = process.env;      // a run of its own, even under a test runner
    await run(process.execPath, ["--test", "--test-reporter=dot", join(root, "checks", "*.test.js")],
      { cwd: root, env: { ...env, MONAD_CANDIDATE: candidate }, timeout: 180_000, maxBuffer: 1 << 24 });
  } catch (e) {
    const why = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message;
    world.log({ type: "promote", sha: sha.slice(0, 7), ok: false });
    return { ok: false, why: why.split("\n").slice(-40).join("\n") };
  }
  world.log({ type: "promote", sha: sha.slice(0, 7), ok: true });
  if (!process.env.MONAD_BOOTED) return { ok: true, note: "Checks passed. Monad wasn't started by boot.js, so restart it to run this version." };
  writeFileSync(world.path(".monad", "next"), sha);
  whenIdle(() => process.exit(HANDOVER));
  return { ok: true, note: "Checks passed. It takes over when this turn ends; if it fails in its first five minutes, this version comes back." };
}
