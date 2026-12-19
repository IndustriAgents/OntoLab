import { createHash } from "node:crypto";
import type { Parsed, StructuredCall } from "../../integrations/llm/structured.ts";
import { ProviderError } from "../../integrations/llm/errors.ts";

// A coverage outage should not require paying for the same extraction twice.
// Retain completed stages only after a downstream interruption.
// In-process, short-lived, and isolated by owner, run, step and full request.
const pending = new Map<string, { json: string; timer: NodeJS.Timeout }>();
function remove(key: string) {
  const entry = pending.get(key);
  if (entry) clearTimeout(entry.timer);
  pending.delete(key);
}
export async function resumeExtraction<T>(
  scope: string[],
  work: (first: (call: StructuredCall, send: (call: StructuredCall) => Promise<Parsed>) => Promise<Parsed>) => Promise<T>,
) {
  const completed = new Map<string, string>();
  try {
    return await work(async (call, send) => {
      const key = createHash("sha256")
        .update(JSON.stringify([scope, call]))
        .digest("hex");
      const saved = pending.get(key);
      if (saved) {
        remove(key);
        completed.set(key, saved.json);
        return JSON.parse(saved.json) as Parsed;
      }
      const result = await send(call);
      const json = JSON.stringify(result);
      if (json.length <= 512000) completed.set(key, json);
      return result;
    });
  } catch (error) {
    if (error instanceof ProviderError && (error.retryable || error.status === 502)) {
      for (const [key, json] of completed) {
        remove(key);
        if (pending.size >= 16) remove(pending.keys().next().value!);
        pending.set(key, { json, timer: setTimeout(() => remove(key), 300000).unref() });
      }
    }
    throw error;
  }
}
