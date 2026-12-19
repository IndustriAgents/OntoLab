import type { ABoxResult } from "../shared/contracts/abox";
import { reconcileCandidates } from "../research/eval/archived/adaptiveReview";
import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { parseTBox } from "../shared/ontology/tboxParser";
import { compactRelationSchema } from "../server/modules/extraction/compactRelationSchema";
import { evidenceContext } from "../shared/domain/evidenceContext";
import { existingPropertyFor } from "../server/proposedFacts";
import { resumeExtraction } from "../server/modules/extraction/extractionRetry";
import { ProviderError } from "../server/integrations/llm/errors";
import { relationRisks, literalRisk } from "../research/eval/archived/adaptiveReview";
import type { StructuredCall } from "../server/integrations/llm/structured";

const load = (name: string) => readFileSync("tests/fixtures/domains/" + name, "utf8");
it.each([
  ["org", 9, 31, 2],
  ["prov-o", 30, 44, 6],
  ["sosa", 13, 21, 2],
] as const)("round trips %s including literal identifiers", (name, c, o, d) => {
  const t = parseTBox(load(name + ".ttl"));
  expect([t.classes.length, t.objectProps.length, t.dataProps.length]).toEqual([c, o, d]);
  const compact = compactRelationSchema(t, true, true)!;
  expect(
    compact.decode({
      individuals: [{ classUri: compact.schema.classes[0].uri, dataProperties: [{ propUri: compact.schema.dataProps[0].uri }] }],
    }).individuals,
  ).toEqual([{ classUri: t.classes[0].uri, dataProperties: [{ propUri: t.dataProps[0].uri }] }]);
});
it("does not promote standard metadata references", () => {
  const t = parseTBox(
    "@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix prov: <http://www.w3.org/ns/prov#> . prov:Entity a owl:Class . <https://example.org/A> a owl:Class .",
  );
  expect(t.classes.map((c) => c.uri)).toEqual(["https://example.org/A"]);
});
it("finds domain-qualified compounds but avoids ambiguous proposals", () => {
  const props = parseTBox(load("org.ttl")).objectProps;
  expect(existingPropertyFor("organizationalUnitOf", props)?.uri).toMatch(/#unitOf$/);
  expect(
    existingPropertyFor(
      "duplicate",
      props.map((p) => ({ ...p, label: "duplicate" })),
    ),
  ).toBeNull();
});
it("retains the header, code mapping and superseding correction near a claim", () => {
  const text = load("merger.txt"),
    row = "Assurance Officer      A             Marine Director [see correction]",
    start = text.indexOf(row);
  expect(start).toBeGreaterThan(0);
  const context = evidenceContext(text, start, start + row.length).join("\n");
  expect(context).toContain("Unit code");
  expect(context).toContain("Assurance Cell");
  expect(context).toContain("substitute Rail Director");
});
it("triggers review on missing coverage", () => {
  expect(relationRisks("Text", [{ id: "x" }, { id: "y" }], 0)).toContain("Disconnected entities");
  expect(literalRisk("An additional value is 54.", { individuals: [] })).toBe(true);
});
it("resumes successful stages without sharing unrelated results", async () => {
  const send = vi.fn(async () => ({ data: {}, usage: { input_tokens: 2, output_tokens: 1 } }));
  const run = (fail: boolean) =>
    resumeExtraction(["domain-test"], async (stage) => {
      for (const toolName of ["extract", "review"]) await stage({ toolName } as StructuredCall, send);
      if (fail) throw new ProviderError("interrupted", 502, false);
    });
  await expect(run(true)).rejects.toThrow("interrupted");
  await run(false);
  expect(send).toHaveBeenCalledTimes(2);
  await run(false);
  expect(send).toHaveBeenCalledTimes(4);
});

it("flags competing directions for one table row and preserves unrelated evidence", () => {
  const t = parseTBox(load("org.ttl"));
  const propUri = t.objectProps.find((p) => p.uri.endsWith("#postIn"))!.uri;
  const link = (targetId: string, quote: string) => ({ propUri, targetId, evidence: [{ quote, status: "unverified" as const }] });
  const graph: ABoxResult = {
    individuals: [
      { id: "unit", classUri: "unit", objectProperties: [link("officer", "Officer    Q"), link("other", "An unrelated assertion.")] },
      { id: "officer", classUri: "post", objectProperties: [link("unit", "Title    Department\nOfficer    Q")] },
      { id: "other", classUri: "other" },
    ],
  };
  expect(reconcileCandidates(graph, t)).toHaveLength(1);
  expect(graph.individuals[0].objectProperties?.map((p) => p.targetId)).toEqual(["other"]);
  expect(graph.individuals[1].objectProperties?.[0].evidence?.[0].review).toBe(true);
});
it("does not suppress a named event with separate timestamp evidence", () => {
  const t = parseTBox(load("prov-o.ttl"));
  const label = "2024-01-02T03:04:05Z";
  const evidence = [{ quote: "Activity started at " + label, status: "unverified" as const }];
  const graph: ABoxResult = {
    individuals: [
      {
        id: "task",
        classUri: "activity",
        dataProperties: [{ propUri: "date", value: label, evidence }],
        objectProperties: [{ propUri: "start", targetId: "event", evidence }],
      },
      { id: "event", label: "Opening", classUri: "event" },
    ],
  };
  expect(reconcileCandidates(graph, t)).toEqual([]);
  graph.individuals[1].label = label;
  expect(reconcileCandidates(graph, t)).toHaveLength(1);
  expect(graph.individuals).toHaveLength(1);
  expect(graph.individuals[0].dataProperties?.[0].value).toBe(label);
});
