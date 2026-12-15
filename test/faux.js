// A scripted model for tests: pi's own faux provider, wired into a Monad.
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } from "@earendil-works/pi-ai/compat";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export { fauxAssistantMessage, fauxToolCall, fauxText };

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait for `fn` (sync or async) to give something, and return it; fail naming `what` after `ms`. */
export async function until(what, fn, ms = 5000) {
  for (const t = Date.now(); Date.now() - t < ms; await pause(20)) { const v = await fn(); if (v) return v; }
  throw new Error(`never: ${what}`);
}

const temps = [];
process.once("exit", () => { for (const d of temps) try { rmSync(d, { recursive: true, force: true }); } catch {} });   // best effort: a killed helper may still be writing
/** A fresh folder under the system's temp, removed when this test file's process exits. */
export function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

export async function fauxRuntime({ tokensPerSecond = 4000 } = {}) {
  const faux = fauxProvider({ tokensPerSecond });
  const dir = tempDir("monad-auth-");
  process.env.PI_CODING_AGENT_DIR ||= join(dir, "pi");   // never the real ~/.pi/agent: its settings and MCP servers stay out of tests
  const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey(faux.provider.id ?? "faux", "test");
  const model = faux.getModel();
  return { faux, runtime, model: `${model.provider}/${model.id}` };
}

/** The latest input the model can see (a typed message or a ui_event), past the run's own "Now:" note. */
export function lastInput(context) {
  const text = (m) => (typeof m.content === "string" ? m.content : m.content.map((x) => x.text || "").join(""));
  const m = context.messages.findLast((m) => (m.role === "user" || m.role === "custom") && m.details?.deliver !== "later" && !text(m).startsWith("Now: "));
  return m ? text(m) : "";
}
