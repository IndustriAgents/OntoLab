import { describe, expect, it } from "vitest";
import { extractABox } from "../research/eval/archived/extract.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import type { StructuredCall } from "../server/integrations/llm/structured.ts";

const tbox = parseTBox(`@prefix :<https://plant.example/#>.
@prefix owl:<http://www.w3.org/2002/07/owl#>.
@prefix rdfs:<http://www.w3.org/2000/01/rdf-schema#>.
:Machine a owl:Class. :Pump a owl:Class; rdfs:subClassOf :Machine.
:Sensor a owl:Class.
:monitors a owl:ObjectProperty; rdfs:domain :Sensor; rdfs:range :Machine.
<https://measure.example/rating> a owl:DatatypeProperty; rdfs:domain :Machine; rdfs:range <http://www.w3.org/2001/XMLSchema#decimal>.`);
const monitors = tbox.objectProps[0].uri;
const rating = tbox.dataProps[0].uri;
const pump = "https://plant.example/#Pump";
const sensor = "https://plant.example/#Sensor";
const text = "Sensor S1 monitors pump P4. Pump P4 has a rating of 9.";
const documents = [{ name: "plant", text }];
const individual = {
  id: "p4",
  label: "P4",
  classUri: pump,
  sourceEvidence: text,
  dataProperties: [{ propUri: rating, value: "9", datatype: "decimal", quote: text }],
};
function model(responses: Record<string, unknown>[]) {
  const calls: StructuredCall[] = [];
  return {
    calls,
    provider: "mock" as const,
    model: "mock-1",
    firstExtraction: async (call: StructuredCall) => {
      calls.push(call);
      const data = responses.shift();
      if (!data) throw new Error("Unexpected call");
      return { data, usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 3 } };
    },
  };
}

describe("property-first extraction", () => {
  it("uses grounded pairs as hints, retains the full schema and accounts for all three calls", async () => {
    const ctx = model([
      { properties: [monitors, "unknown", monitors] },
      {
        pairs: [
          { property: monitors, subject: "S1" },
          { property: monitors, subject: "S1" },
          { property: monitors, subject: "invented" },
          { property: "unknown", subject: "P4" },
        ],
      },
      {
        individuals: [individual],
        relations: [
          {
            subject: "S1",
            subjectId: "s1",
            subjectType: sensor,
            object: "P4",
            objectId: "p4",
            objectType: pump,
            propUri: monitors,
            quote: text,
          },
        ],
      },
    ]);
    const result = await extractABox({ tbox, documents, propertyFirst: true, proposeTerms: true, reviewAssertions: true }, ctx);
    expect(ctx.calls.map((c) => c.toolName)).toEqual(["select_properties", "identify_subjects", "emit_abox"]);
    expect(JSON.parse(ctx.calls[1].extra!)).toEqual({ suggestedProperties: [monitors] });
    expect(JSON.parse(ctx.calls[2].extra!)).toEqual({ checklist: [{ property: monitors, subjects: ["S1"] }] });
    expect(ctx.calls[2].schema.properties).not.toHaveProperty("proposedTerms");
    expect(result.usage).toEqual({ input_tokens: 30, output_tokens: 6, cache_read_input_tokens: 9 });
    expect(result.abox.individuals.find((x) => x.id === "s1")?.objectProperties?.[0]).toMatchObject({
      propUri: monitors,
      targetId: "p4",
      evidence: [{ quote: text }],
    });
    expect(result.abox.individuals.find((x) => x.id === "p4")?.dataProperties?.[0]).toMatchObject({
      propUri: rating,
      value: "9",
      datatype: "http://www.w3.org/2001/XMLSchema#decimal",
    });
  });
  it("supports data-only vocabularies and a missed property in the first pass", async () => {
    const ctx = model([{ properties: [] }, { pairs: [{ property: rating, subject: "P4" }] }, { individuals: [individual] }]);
    const result = await extractABox({ tbox: { ...tbox, objectProps: [] }, documents, propertyFirst: true }, ctx);
    expect(ctx.calls[2].extra).toContain(rating);
    expect(result.abox.individuals[0].dataProperties![0].value).toBe("9");
  });
  it("keeps class-only schemas usable without empty property enums", async () => {
    const ctx = model([{ individuals: [{ ...individual, dataProperties: [] }] }]);
    const result = await extractABox({ tbox: { ...tbox, objectProps: [], dataProps: [] }, documents, propertyFirst: true }, ctx);
    expect(ctx.calls.map((c) => c.toolName)).toEqual(["emit_abox"]);
    expect(result.abox.individuals[0].classUri).toBe(pump);
  });
  it("handles multiple subjects in a larger ontology without relying on unique local names", async () => {
    const other = "https://other.example/#monitors";
    const schema = {
      ...tbox,
      objectProps: [
        ...tbox.objectProps,
        { ...tbox.objectProps[0], uri: other },
        ...Array.from({ length: 100 }, (_, i) => ({ ...tbox.objectProps[0], uri: "urn:plant:link" + i })),
      ],
    };
    const ctx = model([
      { properties: [monitors, other] },
      {
        pairs: [
          { property: monitors, subject: "S1" },
          { property: monitors, subject: "S2" },
          { property: other, subject: "S2" },
        ],
      },
      { individuals: [individual], relations: [] },
    ]);
    const result = await extractABox(
      {
        tbox: schema,
        documents: [{ name: "plant", text: text + " Sensor S2 is offline." }],
        propertyFirst: true,
      },
      ctx,
    );
    expect(JSON.parse(ctx.calls[2].extra!).checklist).toEqual([
      { property: monitors, subjects: ["S1", "S2"] },
      { property: other, subjects: ["S2"] },
    ]);
    expect(result.abox.individuals).toHaveLength(1);
    expect(result.abox.individuals[0].objectProperties).toBeUndefined();
  });

  it("fails explicitly on a malformed planning response", async () => {
    await expect(extractABox({ tbox, documents, propertyFirst: true }, model([{}]))).rejects.toThrow("Missing property selections");
  });
});
