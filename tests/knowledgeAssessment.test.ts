import { assessIdentityChanges } from "../shared/domain/knowledge/changeSet";
import { reasonModules } from "../shared/ontology/reasoner";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseTBox } from "../shared/ontology/tboxParser";
import type { ABoxResult } from "../shared/contracts/abox";
import { assessChanges, keepSeparate, previewSplit, replaySplits, explicitTypeSupport } from "../shared/domain/knowledge/assessment";
import { corpusUserEdit, corpusIdentityIndex, preserveCorpusDecisions, withoutSources } from "../shared/domain/corpusGraph";
import { findMergeCandidates } from "../server/modules/review/resolution";
import { planLookup } from "../server/modules/answers/queryPlanning";

const ttl = readFileSync(new URL("./fixtures/pizza/published-subset.ttl", import.meta.url), "utf8");
const tbox = parseTBox(ttl);
const ns = "http://www.co-ode.org/ontologies/pizza/pizza.owl#";
const propUri = ns + "hasTopping";
const docs = ["lunch", "dinner"];
const origins = docs.map((documentId) => ({ kind: "document" as const, documentId }));
const evidence = docs.map((documentId) => ({ status: "verified" as const, quote: documentId + " mozzarella", documentId }));
function pizza(): ABoxResult {
  return {
    individuals: [
      ...["Roma", "Brooklyn"].map((id, n) => ({
        id,
        classUri: ns + "Pizza",
        origins: [origins[n]],
        objectProperties: [{ targetId: "cheese", propUri, evidence: [evidence[n]], origins: [origins[n]] }],
      })),
      { id: "cheese", classUri: ns + "MozzarellaTopping", evidence, origins },
    ],
  };
}
describe("proposed graph assessment", () => {
  it("partitions the original published ontology conflict without losing evidence", async () => {
    const original = pizza();
    const index = assessChanges(original, tbox);
    expect(index.shared).toHaveLength(1);
    const fixed = previewSplit(original, index, index.shared[0])!;
    expect(original.individuals).toHaveLength(3);
    expect(fixed.individuals.slice(2).map((i) => i.evidence)).toEqual([[evidence[0]], [evidence[1]]]);
    expect(fixed.individuals[1].objectProperties![0].evidence).toEqual([evidence[1]]);
    const after = assessChanges(fixed, tbox);
    expect(after.shared).toHaveLength(0);
    expect(after.mergeConflict(["cheese", "cheese-for-Brooklyn"])).toMatch(/share/);
    for (const i of fixed.individuals.slice(2)) i.label = "mozzarella";
    expect((await findMergeCandidates(fixed, tbox, { embedder: null })).candidates.filter((c) => c.decision === "merge")).toHaveLength(0);
    expect(withoutSources(fixed, new Set(["dinner"])).abox.individuals.map((i) => i.id)).toEqual(["Roma", "cheese"]);
  });
  it("declines ambiguous repairs and ignores rejected edges", () => {
    const a = pizza();
    a.individuals[1].objectProperties![0].evidence = [evidence[0]];
    const index = assessChanges(a, tbox);
    expect(previewSplit(a, index, index.shared[0])).toBeUndefined();
    a.individuals[1].objectProperties![0].review = { status: "rejected", by: "user" };
    expect(assessChanges(a, tbox).shared).toHaveLength(0);
  });
  it("allows machines to share a manufacturer and rejects a transitive merge across exclusions", async () => {
    const schema = parseTBox(
      "@prefix : <https://example.org/> . @prefix owl: <http://www.w3.org/2002/07/owl#> . :Machine a owl:Class . :Manufacturer a owl:Class . :madeBy a owl:ObjectProperty .",
    );
    const graph: ABoxResult = {
      individuals: [
        ...["A", "B", "C"].map((id) => ({
          id,
          label: "same",
          classUri: "https://example.org/Machine",
          objectProperties: [{ propUri: "https://example.org/madeBy", targetId: "factory" }],
        })),
        { id: "factory", classUri: "https://example.org/Manufacturer" },
      ],
    };
    expect(assessChanges(graph, schema).shared).toHaveLength(0);
    expect((await findMergeCandidates(graph, schema, { embedder: null })).candidates.some((c) => c.decision === "merge")).toBe(true);
    const distinct = keepSeparate(graph, ["A", "C"]);
    const replay = preserveCorpusDecisions(graph, corpusIdentityIndex(distinct));
    expect(replay.individuals[0].differentFrom).toBeUndefined();
    expect(assessChanges(replay, schema).mergeConflict(["A", "B", "C"])).toMatch(/separate/);
    expect((await findMergeCandidates(replay, schema, { embedder: null })).candidates.some((c) => c.decision === "merge")).toBe(false);
  });
  it("only compiles an unambiguous single-hop query using schema IRIs", () => {
    const graph = pizza();
    const question = "Which toppings does Brooklyn have? Cite the menu.";
    expect(planLookup(question, graph, tbox, ns)?.query).toContain("<" + propUri + ">");
    expect(planLookup("Which toppings does Brooklyn have in version 2?", graph, tbox, ns)).toBeUndefined();
    graph.individuals[0].label = "Brooklyn";
    expect(planLookup(question, graph, tbox, ns)).toBeUndefined();
  });
});
it("recomputes split provenance from trusted facts and restores the reviewed owner on a single-source update", () => {
  const stored = pizza();
  const index = assessChanges(stored, tbox);
  const preview = structuredClone(previewSplit(stored, index, index.shared[0])!);
  preview.individuals[3].evidence![0].quote = "invented";
  const proof = replaySplits(stored, preview, tbox);
  const before = {
    baseIri: ns,
    modules: [],
    abox: proof,
    corpus: {
      ontology: { projectId: "p", revisionId: "r", number: 1, hash: "hash", name: "schema" },
      sources: [],
      suppressed: [],
      losses: [],
    },
  };
  const saved = corpusUserEdit(before, { ...before, abox: preview }).abox!;
  expect(saved.individuals[3].evidence).toEqual([evidence[1]]);
  expect(saved.individuals[1].objectProperties![0].evidence).toEqual([evidence[1]]);
  const update = withoutSources(pizza(), new Set(["lunch"])).abox;
  const revised = preserveCorpusDecisions(update, corpusIdentityIndex(saved));
  expect(revised.individuals[0].objectProperties![0].targetId).toBe("cheese-for-Brooklyn");
  expect(revised.individuals[1].id).toBe("cheese-for-Brooklyn");
});
it("does not treat a base sentence as direct classification evidence", () => {
  const type = (quote: string) => explicitTypeSupport({ classUri: ns + "Margherita", evidence: [{ quote, status: "verified" }] });
  expect(type("The Roma has a thin and crispy base.")).toBe(false);
  expect(type("The Roma is a Margherita pizza.")).toBe(true);
});

it("blocks a conflicting batch without applying earlier decisions", () => {
  const a = pizza();
  const result = assessIdentityChanges(a, tbox, [
    { kind: "separate", ids: ["Roma", "Brooklyn"] },
    { kind: "merge", ids: ["Roma", "Brooklyn"] },
  ]);
  expect(result.status).toBe("blocked");
  expect(a.individuals[0].keepSeparate).toBeUndefined();
});
it("matches the full reasoner under the default identity policy", () => {
  const a = pizza(),
    index = assessChanges(a, tbox);
  const modules = [{ name: "published-subset.ttl", turtle: ttl }];
  expect(reasonModules(modules, { abox: a }).report.clashes.map((c) => c.code)).toContain("inverse-functional-clash");
  expect(reasonModules(modules, { abox: previewSplit(a, index, index.shared[0]) }).report.consistent).toBe(true);
});

it("replays separate chunks of one menu with their attached attributes and links", () => {
  const a = structuredClone(pizza());
  const target = a.individuals[2];
  for (const [n, doc] of docs.entries()) {
    Object.assign(target.evidence![n], { documentId: "menu", chunkId: doc });
    Object.assign(target.origins![n], { documentId: "menu", chunkId: doc });
  }
  target.dataProperties = [{ propUri: ns + "weight", value: "1", evidence: [target.evidence![0]] }];
  target.objectProperties = [{ propUri: ns + "related", targetId: "Roma", evidence: [target.evidence![1]] }];
  const index = assessChanges(a, tbox);
  const fixed = previewSplit(a, index, index.shared[0])!;
  expect(fixed.individuals[2].dataProperties).toHaveLength(1);
  expect(fixed.individuals[2].objectProperties).toHaveLength(0);
  expect(fixed.individuals[3].objectProperties).toHaveLength(1);
  expect(fixed.individuals[3].dataProperties).toHaveLength(0);
  expect(replaySplits(a, fixed, tbox)).toEqual(fixed);
  target.dataProperties[0].evidence = target.evidence;
  expect(previewSplit(a, index, index.shared[0])).toBeUndefined();
});

it("checks inherited disjoint types from a domain after a merge", () => {
  const schema =
    parseTBox(`@prefix : <https://x/> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
 :A a owl:Class; owl:disjointWith :B . :B a owl:Class . :C a owl:Class . :p a owl:ObjectProperty; rdfs:domain :A .`);
  const a = {
    individuals: [
      { id: "a", classUri: "https://x/C", objectProperties: [{ propUri: "https://x/p", targetId: "c" }] },
      { id: "b", classUri: "https://x/B" },
      { id: "c", classUri: "https://x/C" },
    ],
  };
  expect(assessChanges(a, schema).mergeConflict(["a", "b"])).toBeUndefined();
  expect(assessIdentityChanges(a, schema, [{ kind: "merge", ids: ["a", "b"] }])).toMatchObject({ status: "blocked" });
});
it("compiles bounded count, reverse and two-hop plans", () => {
  const a = pizza();
  expect(planLookup("How many toppings does Roma have?", a, tbox, ns)?.count).toBe(true);
  expect(planLookup("What has cheese as a topping?", a, tbox, ns)?.query).toContain("?value <" + propUri + ">");
  expect(planLookup("What are the toppings of the base of Roma?", a, tbox, ns)?.query).toContain("?via <" + propUri + ">");
  expect(planLookup("What are the costs of the base of Roma?", a, tbox, ns)).toBeUndefined();
});
