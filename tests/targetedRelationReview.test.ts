import { expect, it, vi } from "vitest";
import { hashEmbedder } from "../server/ml/embeddings.ts";
import { targetedRelationReview } from "../research/eval/archived/targetedRelationReview.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import type { ABoxResult } from "../shared/contracts/abox.ts";

const model = vi.hoisted(() => vi.fn());
vi.mock("../server/integrations/llm/structured.ts", () => ({ callStructured: model }));

it("extends the frozen graph only with new, typed edges whose two mentions occur in the located quote", async () => {
  const schema = parseTBox(`@prefix :<https://ex.test/>. @prefix owl:<http://www.w3.org/2002/07/owl#>.
    @prefix rdfs:<http://www.w3.org/2000/01/rdf-schema#>.
    :Person a owl:Class. :Site a owl:Class. :visits a owl:ObjectProperty; rdfs:domain :Person; rdfs:range :Site.`);
  const ns = "https://ex.test/";
  const base: ABoxResult = { individuals: [{ id: "ada", classUri: ns + "Person", label: "Ada" }] };
  const doc = { name: "notes", text: "Ada visits York. Bob visits Bath." };
  const row = {
    subject: "Ada",
    subjectId: "ada",
    subjectType: ns + "Person",
    object: "York",
    objectId: "york",
    objectType: ns + "Site",
    propUri: ns + "visits",
    quote: "Ada visits York.",
  };
  model.mockResolvedValueOnce({
    data: {
      relations: [
        row,
        row,
        { ...row, object: "Bath", objectId: "bath" },
        { ...row, objectType: ns + "Person", objectId: "wrong-type" },
        { ...row, quote: "Ada travels to York." },
      ],
    },
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const result = await targetedRelationReview(base, schema, doc, hashEmbedder, { provider: "mock", model: "test" });
  expect(result.trace).toMatchObject({ proposed: 5, located: 4, accepted: 1 });
  expect(result.abox.individuals).toHaveLength(2);
  expect(result.abox.individuals[0].objectProperties).toMatchObject([
    { propUri: row.propUri, targetId: "york", evidence: [{ quote: row.quote, mentions: { subject: "Ada", object: "York" } }] },
  ]);
  expect(base.individuals).toHaveLength(1);
  expect(base.individuals[0].objectProperties).toBeUndefined();
});

it("reviews a source-discovered endpoint only in a proposed direction and with the permitted property", async () => {
  const schema = parseTBox(`@prefix :<https://ex.test/>. @prefix owl:<http://www.w3.org/2002/07/owl#>.
    @prefix rdfs:<http://www.w3.org/2000/01/rdf-schema#>.
    :Person a owl:Class. :Site a owl:Class. :visits a owl:ObjectProperty; rdfs:domain :Person; rdfs:range :Site.`);
  const ns = "https://ex.test/";
  const base = { individuals: [{ id: "ada", classUri: ns + "Person", label: "Ada" }] };
  const doc = { name: "notes", text: "Ada visits York." };
  const forward = {
    subjectId: "ada",
    subjectType: ns + "Person",
    subject: "Ada",
    propUri: ns + "visits",
    objectId: "source_span_1",
    objectType: ns + "Site",
    object: "York",
    quote: doc.text,
  };
  model.mockResolvedValueOnce({
    data: { relations: [forward, { ...forward, objectId: "invented" }] },
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const result = await targetedRelationReview(base, schema, doc, hashEmbedder, { provider: "mock", model: "test" }, "pair");
  expect(result.trace.pairs).toEqual([
    { subjectId: "ada", subject: "Ada", objectId: "source_span_1", object: "York", properties: [ns + "visits"] },
  ]);
  expect(result.trace.accepted).toBe(1);
  expect(result.abox.individuals).toHaveLength(2);
});
