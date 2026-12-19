import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { auditSelected, groundClaims, reviewReasons, excludedStatement } from "../research/eval/archived/claimEvidence";
import { assembleSourceRelations } from "../server/modules/extraction/sourceRelations";
import { conformAbox } from "../server/modules/extraction/validation";
import { parseTBox } from "../shared/ontology/tboxParser";
import { accurate, evaluate, type RecordData } from "../scripts/pizza-evaluation";
import { cases } from "../scripts/pizza-menus";

const fixture = (file: string) => readFileSync(new URL("./fixtures/pizza/" + file, import.meta.url), "utf8");
const tbox = parseTBox(fixture("published-subset.ttl"));
const records = JSON.parse(fixture("luna-prompt-responses.json")) as Record<
  keyof typeof cases,
  {
    direct: unknown;
    adaptive: { doc: string; raw: { individuals: unknown[]; relations: Record<string, unknown>[] }; additions: unknown[] }[];
  }
>;
const ns = "http://www.co-ode.org/ontologies/pizza/pizza.owl#";
const type = ns + "Margherita",
  propUri = ns + "hasTopping";
const verified = { quote: "The Roma has a thin and crispy base.", status: "verified" as const };
describe("Pizza claim support", () => {
  it("takes the classification from the named subject and preserves the relationship quote", () => {
    const graph = {
      individuals: [
        {
          id: "r",
          label: "Roma",
          classUri: type,
          evidence: [verified],
          objectProperties: [{ propUri: ns + "hasBase", targetId: "b", evidence: [verified] }],
        },
      ],
    };
    const result = groundClaims(graph, tbox, cases.original[0]);
    expect(result.abox.individuals[0].evidence?.[0].quote).toBe("The Roma is a Margherita pizza.");
    expect(result.abox.individuals[0].objectProperties?.[0].evidence).toEqual([verified]);
    const other = groundClaims(graph, tbox, "The Other Roma is a Margherita pizza. The Roma has a thin and crispy base.");
    expect(other.notes.join()).toContain("Check type evidence");
    expect(other.abox.individuals[0].evidence?.[0].quote).toBe(verified.quote);
  });
  it("keeps excluded mentions out of positive links and preserves independent support", () => {
    const excluded = { quote: "Tomato is available on request but is not included.", status: "unverified" as const };
    const included = { quote: "The Garden has tomato.", status: "unverified" as const };
    const graph = {
      individuals: [
        { id: "r", label: "The Roma", classUri: type, objectProperties: [{ propUri, targetId: "t", evidence: [excluded] }] },
        { id: "t", label: "Tomato", classUri: ns + "TomatoTopping", evidence: [excluded] },
      ],
    };
    const result = groundClaims(graph, tbox, excluded.quote);
    expect(result.abox.individuals.map((i) => i.id)).toEqual(["r"]);
    expect(result.abox.individuals[0].objectProperties).toEqual([]);
    expect(result.notes.join()).toContain(excluded.quote);
    graph.individuals[1].evidence!.push(included);
    const other = groundClaims(graph, tbox, excluded.quote + " " + included.quote);
    expect(other.abox.individuals[1].evidence).toEqual([included]);
  });
  it.each([
    "The Roma has mozzarella and optional tomato.",
    "Tomato is not only included but recommended.",
    "Tomato is included, but garlic is optional.",
  ])("keeps mixed assertions for review: %s", (line) => expect(excludedStatement(line)).toBe(false));
  it("requests coverage for an omitted list item, even if the remaining quote is exact", () => {
    const { raw } = records.original.adaptive[0];
    const rows = raw.relations.filter((r) => !String(r.object).includes("tomato"));
    const a = assembleSourceRelations(raw.individuals, rows, tbox, [{ text: cases.original[0], name: "lunch.md" }]);
    expect(reviewReasons(cases.original[0], tbox, a.individuals, a.dropped)).toContain("Incomplete list");
  });
  for (const name of ["original", "contrast"] as const)
    it("replays live Luna " + name + " responses against the same expected graph", () => {
      const record = records[name];
      const results = record.adaptive.map(({ doc, raw, additions }, i) => {
        const text = cases[name][i];
        const first = assembleSourceRelations(raw.individuals, raw.relations, tbox, [{ name: doc, text }]);
        const reasons = reviewReasons(text, tbox, first.individuals, first.dropped);
        if (name === "original") expect(reasons).toEqual([]);
        else expect(reasons).toContain("Conditional or indirect wording");
        const assembled = assembleSourceRelations(raw.individuals, [...raw.relations, ...additions], tbox, [{ name: doc, text }]);
        const result = groundClaims(conformAbox(assembled.individuals, tbox).abox, tbox, text);
        return { doc, abox: result.abox };
      });
      const run: RecordData = {
        name,
        ms: 0,
        calls: [],
        usage: { input_tokens: 0, output_tokens: 0 },
        text: JSON.stringify(record.direct),
        method: "direct",
        results,
      };
      const direct = evaluate(run);
      const adaptive = evaluate({ ...run, method: "adaptive" });
      expect(accurate(direct)).toBe(true);
      expect(accurate(adaptive)).toBe(true);
      expect(adaptive.matched).toBe(direct.matched);
    });
});

it("samples only the configured fraction of otherwise clear cases reproducibly", () => {
  expect(auditSelected("document", 0)).toBe(false);
  expect(auditSelected("document", 100)).toBe(true);
  const sample = (n: number) => auditSelected(String(n), 50);
  const values = Array.from({ length: 50 }, (_, i) => sample(i));
  expect(new Set(values).size).toBe(2);
  expect(values).toEqual(values.map((_, i) => sample(i)));
});

it("retains concepts explicitly describing optional items and leaves discovery mode intact", () => {
  const quote = "The bracket is optional.";
  const graph = {
    individuals: [{ id: "b", label: "bracket", classUri: "urn:OptionalPart", evidence: [{ quote, status: "unverified" as const }] }],
  };
  const schema = { ...tbox, classes: [...tbox.classes, { uri: "urn:OptionalPart" }] };
  expect(groundClaims(graph, schema, quote).abox.individuals).toHaveLength(1);
  expect(groundClaims(graph, tbox, quote, false).abox.individuals).toHaveLength(1);
});
it("routes conflicting identities and incompatible endpoints to review", () => {
  const a = { id: "a", label: "Roma", classUri: type, objectProperties: [{ propUri, targetId: "b", quote: "Roma has Brooklyn." }] };
  const other = { ...a, id: "other", label: "Other" };
  const b = { id: "b", label: "Brooklyn", classUri: type };
  const reasons = reviewReasons("Roma has Brooklyn.", tbox, [a, other, b], 1);
  expect(reasons).toEqual(expect.arrayContaining(["Incompatible endpoint types", "Conflicting identities", "Dropped or empty extraction"]));
});
