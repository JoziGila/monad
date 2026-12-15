// Steps: a background helper's steps as it takes them, a few words each, in
// .state/helpers/<name>.steps: the one view of a run still going. The mind reads it when asked;
// the voice tells what is new in a quiet moment (voice.js). bin/pi loads this into every helper.
//
// Trust: only stepNote's words leave a step (a search query, a site's name), never a command, its
// output or a page, so nothing a helper reads or holds reaches the file.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { stepNote } from "./voice.js";

export const stepsFile = (dir, name) => join(dir, `${name}.steps`);

/** Whether process `pid` is still there: a watcher that died leaves its .pid behind. */
export function alive(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }   // there, just not ours to signal
}

export default function (pi) {
  const name = process.env.MONAD_HELPER;
  if (name) noteSteps(pi, stepsFile(join(".state", "helpers"), name));   // a run in the foreground prints its own way
}

/** Each step a helper starts, as a line in `file`; steps inside a step (a script's own calls) are its own business. */
export function noteSteps(pi, file) {
  pi.on("tool_execution_start", (e) => {
    const note = !e.parentToolCallId && stepNote(e.toolName, e.args);
    if (note) try { appendFileSync(file, `${note}\n`); } catch {}
  });
}
