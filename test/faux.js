// A scripted model for tests: pi's own faux provider, wired into a Monad.
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } from "@earendil-works/pi-ai/compat";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export { fauxAssistantMessage, fauxToolCall, fauxText };

export async function fauxRuntime({ tokensPerSecond = 4000 } = {}) {
  const faux = fauxProvider({ tokensPerSecond });
  const dir = mkdtempSync(join(tmpdir(), "monad-auth-"));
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
