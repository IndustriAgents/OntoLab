import { getEncoding } from "js-tiktoken";
import { toStrictSchema } from "../../../server/modules/extraction/schemas.ts";
import type { StructuredCall, Usage } from "../../../server/integrations/llm/structured.ts";

let encoder: ReturnType<typeof getEncoding>;
const count = (text: string) => (encoder ??= getEncoding("o200k_base")).encode(text, [], []).length;

export function usageTrace() {
  const calls: { tool: string; usage: Usage; estimated: Record<string, number> }[] = [];
  function onUsage(call: StructuredCall, usage: Usage) {
    const catalogue = /=== T-BOX ===\n([\s\S]*?)\n=== END T-BOX ===/.exec(call.system)?.[1] ?? "";
    calls.push({
      tool: call.toolName,
      usage,
      estimated: {
        instructions: count(catalogue ? call.system.replace(catalogue, "") : call.system),
        catalogue: count(catalogue) + count(call.extra ?? ""),
        jsonSchema: count(JSON.stringify(toStrictSchema(call.schema))),
        docText: count((call.docs ?? []).map((d) => d.text).join("\n")),
        lead: count(call.lead),
      },
    });
  }
  return { calls, onUsage };
}
