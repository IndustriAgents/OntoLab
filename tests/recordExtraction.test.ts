import { describe, it, expect, vi, afterEach } from "vitest";
import { parseTBox } from "../shared/ontology/tboxParser";
import { recordPlan, supportsDirectRecord } from "../research/eval/archived/recordExtraction";
import { extractABox } from "../research/eval/archived/extract";
import type { StructuredCall } from "../server/integrations/llm/structured";

const schema =
  parseTBox(`@prefix :<https://example.net/>. @prefix owl:<http://www.w3.org/2002/07/owl#>. @prefix rdfs:<http://www.w3.org/2000/01/rdf-schema#>.
:Report a owl:Class. :Reference a owl:Class.
:references a owl:ObjectProperty; rdfs:domain :Report; rdfs:range :Reference.
:issueDate a owl:DatatypeProperty; rdfs:domain :Report; rdfs:range <http://www.w3.org/2001/XMLSchema#string>.`);
const doc = { name: "record.txt", text: "Title: Survey report\r\nReferences: 314, 401\r\nIssued May 17, \r\n   2025\r\nUnrelated 314" };
const raw = {
  name: "Survey report",
  facts: [
    { property: "references", value: "314", line: 2 },
    { property: "references", value: "401", line: 2 },
    { property: "issueDate", value: "May 17, 2025", line: 3 },
  ],
};
const usage = { input_tokens: 100, output_tokens: 10 };
afterEach(() => vi.unstubAllEnvs());
describe("direct records", () => {
  it("excludes ambiguous or expressive vocabularies and supports rollback", () => {
    expect(supportsDirectRecord(schema)).toBe(true);
    expect(supportsDirectRecord({ ...schema, subClassOf: { a: ["b"] } })).toBe(false);
    expect(supportsDirectRecord({ ...schema, objectProps: [{ ...schema.objectProps[0], range: [] }] })).toBe(false);
    expect(supportsDirectRecord({ ...schema, dataProps: [{ ...schema.dataProps[0], functional: true }] })).toBe(false);
    vi.stubEnv("ONTOLAB_DIRECT_RECORDS", "0");
    expect(recordPlan(schema, doc)).toBeUndefined();
  });
  it("locates wrapped values in original text, retains document scope and deduplicates repeated facts", () => {
    const record = recordPlan(schema, doc)!.decode({ ...raw, facts: [...raw.facts, raw.facts[0]] })!;
    expect(record.count).toBe(3);
    expect(record.flags).toEqual([]);
    expect(record.data.individuals).toMatchObject([
      { label: raw.name, dataProperties: [{ value: "May 17, 2025", quote: "Issued May 17, \r\n   2025" }] },
      { label: "314" },
      { label: "401" },
    ]);
    const other = recordPlan(schema, { ...doc, name: "another.txt" })!.decode(raw)!;
    expect(other.data.individuals).not.toEqual(record.data.individuals);
  });
  it("quarantines ambiguous pointers and flags incomplete lists, never invents a subject", () => {
    const plan = recordPlan(schema, doc)!;
    const bad = { ...raw.facts[0], line: 100 };
    const result = plan.decode({ ...raw, facts: [bad, raw.facts[2]] })!;
    expect(result.flags).toEqual(["references"]);
    expect(result.unresolved).toEqual([bad]);
    expect(result.data.relations).toEqual([]);
    expect(plan.decode({ ...raw, name: "Invented report" })).toBeUndefined();
    expect(plan.decode({ ...raw, facts: raw.facts.slice(1) })?.flags).toEqual(["references"]);
  });
  it("uses a single scoped repair and keeps the original valid values", async () => {
    const calls: StructuredCall[] = [];
    const result = await extractABox(
      {
        tbox: schema,
        documents: [doc],
        adaptive: true,
        directRecord: true,
        requireEvidence: true,
        reviewAssertions: true,
        reviewRelationPairs: true,
      },
      {
        provider: "codex-cli",
        model: "gpt-5.6-luna",
        firstExtraction: async (call) => {
          calls.push(call);
          return {
            usage,
            data:
              calls.length === 1
                ? { ...raw, facts: raw.facts.slice(0, 2) }
                : { ...raw, facts: [raw.facts[2], { property: "references", value: "2025", line: 4 }] },
          };
        },
      },
    );
    expect(calls).toHaveLength(2);
    expect(calls[1].schema).toMatchObject({ properties: { facts: { items: { properties: { property: { enum: ["issueDate"] } } } } } });
    expect(result.usage.input_tokens).toBe(200);
    expect(result.abox.individuals).toHaveLength(3);
    expect(result.abox.individuals[0].objectProperties).toHaveLength(2);
    expect(result.abox.individuals[0].dataProperties?.[0].value).toBe("May 17, 2025");
    expect(result.relationTrace?.reviewYield).toMatchObject([{ stage: "record fields", changes: 1 }]);
  });
});
it("keeps late mentions inside the evidence length limit", () => {
  const long = { ...doc, text: "Survey report " + "background ".repeat(250) + "May 17, 2025" };
  const result = recordPlan(schema, long)!.decode({ ...raw, facts: [{ ...raw.facts[2], line: 1 }] });
  const root = result?.data.individuals[0] as { dataProperties: { quote: string }[] };
  const quote = root.dataProperties[0].quote;
  expect(quote.length).toBeLessThanOrEqual(2000);
  expect(quote).toContain("May 17, 2025");
  expect(long.text).toContain(quote);
});
it("never applies a repair for a different subject", async () => {
  let count = 0;
  const result = await extractABox(
    { tbox: schema, documents: [doc], adaptive: true, directRecord: true, requireEvidence: true, reviewAssertions: true },
    {
      provider: "codex-cli",
      model: "gpt-5.6-luna",
      firstExtraction: async () => ({
        usage,
        data: ++count === 1 ? { ...raw, facts: raw.facts.slice(0, 2) } : { name: "Other report", facts: [raw.facts[2]] },
      }),
    },
  );
  expect(count).toBe(2);
  expect(result.abox.individuals[0].dataProperties ?? []).toEqual([]);
  expect(result.relationTrace?.unlocatedReviewRows).toContainEqual(raw.facts[2]);
});
