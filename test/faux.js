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
  const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey(faux.provider.id ?? "faux", "test");
  const model = faux.getModel();
  return { faux, runtime, model: `${model.provider}/${model.id}` };
}

/** The last user-ish message the model can see: a typed message or a ui_event. */
export function lastInput(context) {
  for (let i = context.messages.length - 1; i >= 0; i--) {
    const m = context.messages[i];
    if (m.role === "custom" && m.details?.deliver === "later") continue;   // passive context
    if (m.role === "user" || m.role === "custom") {
      const c = typeof m.content === "string" ? m.content : m.content.map((x) => x.text || "").join("");
      return c;
    }
  }
  return "";
}
