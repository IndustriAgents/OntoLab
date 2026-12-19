import { resolveEvidence } from "../server/modules/evidence/evidence";
import { resumeExtraction } from "../server/modules/extraction/extractionRetry";
import type { StructuredCall } from "../server/integrations/llm/structured";
import { expect, it, vi } from "vitest";
import { extractionCacheKey, isTransient } from "../server/modules/runs/runs";
import { ProviderError } from "../server/integrations/llm/errors";

it("honors explicit transport retry policies even for quota and malformed output", () => {
  for (const status of [429, 502, 503, 504]) expect(isTransient(new ProviderError("stop", status, false))).toBe(false);
  expect(isTransient(new ProviderError("network", 503, true))).toBe(true);
});
it("isolates Luna cache entries across extraction instruction profiles", () => {
  const key = (model: string) => extractionCacheKey({ text: "test" }, "schema", "codex-cli", model);
  try {
    vi.stubEnv("ONTOLAB_CODEX_EXTRACTION_CONTEXT", undefined);
    const compact = key("gpt-5.6-luna"),
      other = key("other");
    vi.stubEnv("ONTOLAB_CODEX_EXTRACTION_CONTEXT", "default");
    expect(key("gpt-5.6-luna")).not.toBe(compact);
    expect(key("other")).toBe(other);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([503, 502])("reuses a successful first response only for an identical interrupted step after %i", async (status) => {
  const call: StructuredCall = {
    provider: "codex-cli",
    model: "gpt-5.6-luna",
    system: "rules",
    schema: { type: "object" },
    toolName: "emit_abox",
    toolDesc: "test",
    lead: "lunch",
  };
  const send = vi.fn(async () => ({ data: { items: ["pizza"] }, usage: { input_tokens: 5, output_tokens: 1 } }));
  const attempt = (scope: string, lead: string, fail = false) =>
    resumeExtraction([scope], async (first) => {
      const result = await first({ ...call, lead }, send);
      if (fail) {
        result.data.items = [];
        throw new ProviderError("coverage interrupted", status, status === 503);
      }
      return result.data;
    });
  await expect(attempt("a", "lunch", true)).rejects.toThrow("interrupted");
  await attempt("b", "lunch");
  await attempt("a", "dinner");
  expect(await attempt("a", "lunch")).toEqual({ items: ["pizza"] });
  expect(send).toHaveBeenCalledTimes(3);
  await attempt("a", "lunch");
  expect(send).toHaveBeenCalledTimes(4);
});
it("uses the source wording for normalized quotes and preserves explicit elisions", () => {
  const source = "The Roma has a thin and crispy base.";
  const quotes = ["the ROMA has   a thin and crispy base.", "The Roma ... crispy base."];
  const graph = resolveEvidence(
    { individuals: quotes.map((sourceEvidence, i) => ({ id: String(i), classUri: "urn:Pizza", sourceEvidence })) },
    { chunk: null, documentText: source, documentId: "menu" },
  );
  expect(graph.individuals.map((i) => i.evidence?.[0].quote)).toEqual([source, quotes[1]]);
});
