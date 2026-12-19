import { describe, it, expect, vi } from "vitest";
import { documentPair, MAX_PAIR_CHARS } from "../server/modules/documents/documentPair";
import type { StructuredCall, Parsed } from "../server/integrations/llm/structured";
import { HttpError } from "../server/http";
import { ProviderError } from "../server/integrations/llm/errors";

const lunch = "The Roma has tomato.";
const dinner = "The Brooklyn has pepperoni.";
const call = (text: string, toolName = "emit_abox"): StructuredCall => ({
  provider: "codex-cli",
  model: "gpt-5.6-luna",
  system: "read",
  lead: "check",
  docs: [{ name: "menu", text }],
  schema: { type: "object" },
  toolName,
  toolDesc: "test",
});
const rows = (quote: string) => ({ relations: [{ quote }] });
const reply = (data: Parsed["data"]): Parsed => ({ data, usage: { input_tokens: 9, output_tokens: 3, cache_read_input_tokens: 5 } });
describe("document pairing", () => {
  it("binds by slot even in reverse arrival order and charges each shared call once", async () => {
    const send = vi.fn(async (req: StructuredCall) =>
      req.toolName === "emit_abox"
        ? reply({ doc1: rows(lunch), doc2: rows(dinner) })
        : reply({ doc1: { relations: [] }, doc2: { relations: [] } }),
    );
    const pair = documentPair(send);
    const [b, a] = await Promise.all([pair.sender(1)(call(dinner)), pair.sender(0)(call(lunch))]);
    expect(a.data).toEqual(rows(lunch));
    expect(b.data).toEqual(rows(dinner));
    for (const k of ["input_tokens", "output_tokens", "cache_read_input_tokens"] as const)
      expect(a.usage[k]! + b.usage[k]!).toBe(reply({}).usage[k]);
    const reviews = await Promise.all([
      pair.sender(0)(call(lunch, "review_source_relations")),
      pair.sender(1)(call(dinner, "review_source_relations")),
    ]);
    expect(reviews.map((r) => r.data)).toEqual([{ relations: [] }, { relations: [] }]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].schema).toHaveProperty("$defs.document");
  });
  it.each([rows(lunch), { relations: [] }, { individuals: [{ sourceEvidence: lunch }] }, { proposedTerms: [{ quote: lunch }] }])(
    "retries only the ungrounded or empty item independently",
    async (invalid) => {
      const send = vi.fn(async (req: StructuredCall) =>
        req.docs ? reply(rows(req.docs[0].text)) : reply({ doc1: rows(lunch), doc2: invalid }),
      );
      const pair = documentPair(send);
      const [a, b] = await Promise.all([pair.sender(0)(call(lunch)), pair.sender(1)(call(dinner))]);
      expect(b.data).toEqual(rows(dinner));
      expect(a.usage.input_tokens + b.usage.input_tokens).toBe(18);
      expect(send.mock.calls[1][0].docs).toEqual(call(dinner).docs);
      expect(send).toHaveBeenCalledTimes(2);
    },
  );
  it("releases a caller when a sibling is skipped", async () => {
    const pair = documentPair(async (req) => reply(rows(req.docs![0].text)));
    const waiting = pair.sender(0)(call(lunch));
    pair.finish();
    expect((await waiting).data).toEqual(rows(lunch));
  });
  it("falls back on a context limit without retrying hard provider failures", async () => {
    for (const error of [new HttpError(413, "context"), new ProviderError("quota", 429, false)]) {
      const send = vi.fn(async (req: StructuredCall) => {
        if (!req.docs) throw error;
        return reply(rows(req.docs[0].text));
      });
      const pair = documentPair(send);
      const results = await Promise.allSettled([pair.sender(0)(call(lunch)), pair.sender(1)(call(dinner))]);
      expect(results.every((r) => r.status === (error.status === 413 ? "fulfilled" : "rejected"))).toBe(true);
      expect(send).toHaveBeenCalledTimes(error.status === 413 ? 3 : 1);
    }
  });
  it("keeps oversized, identical and incompatible inputs separate", async () => {
    for (const other of [
      call("x".repeat(MAX_PAIR_CHARS + 1)),
      call(lunch),
      { ...call(dinner), system: "different" },
      { ...call(dinner), schema: { type: "string" } },
    ]) {
      const send = vi.fn(async (req: StructuredCall) => reply(rows(req.docs![0].text)));
      const pair = documentPair(send);
      await Promise.all([pair.sender(0)(call(lunch)), pair.sender(1)(other)]);
      expect(send).toHaveBeenCalledTimes(2);
    }
  });
});
