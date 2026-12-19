import { flagTypeMismatches } from "../server/modules/retrieval/indexedPassage";
import { expandEndpoints } from "../server/modules/retrieval/indexedPassage";
import { it, expect } from "vitest";
import { indexPassage, prepareRows, missingEvents, needsValueReview } from "../server/modules/retrieval/indexedPassage";
import { parseTBox } from "../shared/ontology/tboxParser";
import { compactRelationSchema } from "../server/modules/extraction/compactRelationSchema";
import { assembleSourceRelations } from "../server/modules/extraction/sourceRelations";

const ns = "https://example.net/";
const t =
  parseTBox(`@prefix :<https://example.net/>. @prefix owl:<http://www.w3.org/2002/07/owl#>. @prefix rdfs:<http://www.w3.org/2000/01/rdf-schema#>.
:Agent a owl:Class. :Person a owl:Class; rdfs:subClassOf :Agent.
:Activity a owl:Class. :by a owl:ObjectProperty; rdfs:domain :Activity; rdfs:range :Agent.
:cost a owl:DatatypeProperty.`);
const source = "Rae measured humidity.\n\nIt was 45%.";
const r = {
  subjectId: "rae",
  subject: "Rae",
  subjectType: ns + "Person",
  objectId: "test",
  object: "measured",
  objectType: ns + "Activity",
  propUri: ns + "by",
  quote: "Rae measured humidity.",
};
it("decodes citations only, preserving original offsets, literal strings, and invalid evidence for review", () => {
  const i = indexPassage(source);
  expect(i.decode({ quote: "S1-S2", sourceEvidence: "[S2]", dataProperties: [{ value: "S1", quote: "S88", moreQuotes: ["S1"] }] })).toEqual(
    { quote: source, sourceEvidence: "It was 45%.", dataProperties: [{ value: "S1", quote: "S88", moreQuotes: [r.quote] }] },
  );
  expect(source.slice(i.spans[1].start, i.spans[1].end)).toBe("It was 45%.");
});
it("repairs uniquely reversed types without altering original candidates or conflating label and mention", () => {
  const nodes = [{ id: "test", classUri: r.objectType, label: "Humidity measurement" }];
  const { prepared, corrections } = prepareRows([r], t, source, nodes);
  expect(corrections).toHaveLength(1);
  const result = assembleSourceRelations(nodes, prepared, t, [{ name: "x", text: source }]);
  expect(result.individuals[0]).toMatchObject({
    label: "Humidity measurement",
    objectProperties: [{ targetId: "rae", mentions: { subject: "measured", object: "Rae" } }],
  });
  expect(r.subject).toBe("Rae");
  expect(prepareRows(prepared, t, source, nodes).corrections).toHaveLength(0);
});
it("does not fabricate missing mentions or silently lose candidates", () => {
  const bad = { ...r, subject: "a fictional person" };
  const { prepared } = prepareRows([bad], t, source, []);
  expect(assembleSourceRelations([], prepared, t, [{ name: "x", text: source }]).rejected).toEqual([
    { index: 0, reason: "Source mention not located" },
  ]);
  expect(prepareRows([bad], t, source, [{ id: "rae", label: "Rae" }]).prepared[0].object).toBe("Rae");
});
it("keeps external domain IRIs and soft schema.org hints separate", () => {
  const model = parseTBox(
    `@prefix :<https://example.net/>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Place a owl:Class. :basedAt a owl:ObjectProperty; <http://www.w3.org/2000/01/rdf-schema#domain> <https://outside.test/User>; <https://schema.org/rangeIncludes> :Place.`,
  );
  expect(model.objectProps[0].range).toEqual([]);
  const p = compactRelationSchema(model, true, true)!.schema.objectProps[0];
  expect(p.domain).toEqual(["https://outside.test/User"]);
  expect(p.rangeHints).toEqual([ns + "Place"]);
});
it("routes missing events separately from unrelated numeric mentions", () => {
  expect(missingEvents(t, source, [])).toHaveLength(1);
  expect(missingEvents(t, source, [{ classUri: ns + "Activity" }])).toEqual([]);
  expect(needsValueReview(t, source, { individuals: [] })).toBe(false);
  expect(needsValueReview(t, "Cost was 15.", { individuals: [] })).toBe(true);
});
it("scopes transient IDs across documents and retains unresolved references without asserting them", () => {
  const raw = {
    individuals: [
      { id: "n1", mention: "Rae", label: "Rae", classUri: r.subjectType },
      { id: "n2", mention: "measured", label: "Test", classUri: r.objectType },
    ],
    relations: [
      { subjectId: "n2", objectId: "n1", propUri: r.propUri, quote: r.quote },
      { subjectId: "bad", objectId: "n1", propUri: r.propUri, quote: r.quote },
    ],
  };
  const result = (name: string) => {
    const doc = { name, text: source };
    const expanded = expandEndpoints(raw, doc);
    return assembleSourceRelations(expanded.individuals, expanded.relations, t, [doc]);
  };
  const a = result("report");
  expect(a.individuals[0].id).not.toBe(result("report-2").individuals[0].id);
  expect(a.individuals[1].objectProperties).toMatchObject([{ targetId: a.individuals[0].id }]);
  expect(a.rejected.map((x) => x.index)).toEqual([1]);
  expect(raw.individuals[0].id).toBe("n1");
});
it("checks for an expressive property before requesting a recommendation review", () => {
  expect(needsValueReview(t, "We must act.", { individuals: [] })).toBe(false);
  expect(
    needsValueReview({ ...t, dataProps: [{ ...t.dataProps[0], uri: ns + "recommendation" }] }, "We must act.", { individuals: [] }),
  ).toBe(true);
});
it("keeps disjoint supporting sentences distinct and never substitutes an out-of-range reference", () => {
  const index = indexPassage("Sample taken. Unrelated material. Sample repeated.");
  expect(index.decode({ sourceEvidence: "S1,S3" })).toEqual({ sourceEvidence: "Sample taken.", moreSourceEvidence: ["Sample repeated."] });
  expect(index.decode({ quote: "S1,S55" })).toEqual({ quote: "S1,S55" });
});
it("flags incompatible endpoint types without inferring an unsupported inverse", () => {
  const evidence = [{ quote: source, status: "unverified" as const, review: false }];
  const graph = {
    individuals: [
      { id: "a", classUri: r.subjectType, objectProperties: [{ propUri: r.propUri, targetId: "b", evidence }] },
      { id: "b", classUri: r.subjectType },
    ],
  };
  expect(flagTypeMismatches(graph, t)).toHaveLength(1);
  expect(evidence[0].review).toBe(true);
  expect(graph.individuals[0].objectProperties?.[0].targetId).toBe("b");
});
it("resolves disjoint ranges without adding the intervening sentence or losing other evidence", () => {
  const index = indexPassage("Alpha. Beta. Gamma. Delta. Epsilon.");
  expect(index.decode({ quote: "S1,S3-S4", moreQuotes: ["S5"] })).toEqual({ quote: "Alpha.", moreQuotes: ["Gamma. Delta.", "Epsilon."] });
  expect(index.decode({ sourceEvidence: "S1-S2,S4" })).toEqual({ sourceEvidence: "Alpha. Beta.", moreSourceEvidence: ["Delta."] });
  for (const quote of ["S1,S3-S2", "S1,S4-S7", "S0,S1", "S2,other"]) expect(index.decode({ quote })).toEqual({ quote });
});
it("separates a canonical ID from a bare list mention only with matching context", () => {
  const quote = "by: 123, 456";
  const raw = { ...r, subjectType: r.objectType, objectType: r.subjectType, object: "DOC 456", quote };
  const nodes = [{ id: r.objectId, label: "DOC 456" }];
  const result = (text: string) => prepareRows([raw], t, text, nodes).prepared[0];
  expect(result("DOC records\n" + quote).object).toBe("456");
  expect(result(quote).object).toBe("DOC 456");
  expect(result("DOC records\nother: 456").object).toBe("DOC 456");
  expect(raw.object).toBe("DOC 456");
});
