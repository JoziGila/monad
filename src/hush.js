// Keys stay out of every shell. Monad reads its keys (~/.monad/keys/env) into its own process, and
// MONAD_HUSH names them; each bash command, the mind's or a helper's, starts by unsetting those
// names, so `env` or a stray log can't send a key to a model. A tool that needs one (bin/web, bin/pi)
// reads the keys file itself.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Load the keys file into this process, and note its names (plus any *_API_KEY) as ones to hush. */
export function loadKeys(dir = process.env.MONAD_KEYS) {
  if (!dir) return;
  let text = "";
  try { text = readFileSync(join(dir, "env"), "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (text) process.loadEnvFile(join(dir, "env"));
  const names = new Set([...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map((m) => m[1]));
  for (const name of Object.keys(process.env)) if (/_API_KEY$/.test(name)) names.add(name);
  process.env.MONAD_HUSH = [...names].sort().join(" ");
}

/** A bash command that runs without the keys in its environment. */
export function hushed(command) {
  const names = (process.env.MONAD_HUSH || "").split(/\s+/).filter((n) => /^[A-Za-z_]\w*$/.test(n));
  return names.length && typeof command === "string" ? `unset ${names.join(" ")}\n${command}` : command;
}

/** As a pi extension (bin/pi loads it into every helper). */
export default function (pi) {
  pi.on("tool_call", (e) => { if (e.toolName === "bash" && e.input) e.input.command = hushed(e.input.command); });
}
