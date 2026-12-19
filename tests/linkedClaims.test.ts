import { it, expect } from "vitest";
import { groundLinks, reconcileGraph, refreshGraph, type GraphSource, type Link } from "../server/modules/evidence/linkedClaims.ts";
const rules = {
  properties: ["part", "contains", "born"],
  inverse: { part: "contains", contains: "part" },
  functional: ["born"],
  chains: [["part", "part", "part"]] as [string, string, string][],
};
const source: GraphSource = {
  id: "a",
  sentences: ["A in B", "B in C"],
  entities: ["A", "B", "C"].map((name, i) => ({ type: "place", names: [name], sentences: i === 1 ? [0, 1] : [i / 2] })),
};
const links: Link[] = [
  [0, "part", 1],
  [1, "part", 2],
];
it("grounds secondary subjects and separates inference from mentions", () => {
  const { facts, rejected } = groundLinks(source, [...links, [1, "part", 10], [0, "unknown", 1]], rules);
  expect(facts).toHaveLength(6);
  expect(rejected).toHaveLength(2);
  expect(facts[1].anchors).toEqual([1]);
  expect(facts.find((f) => f.link[0] === 0 && f.link[2] === 2)).toMatchObject({ parents: links, anchors: [] });
});
it("withdraws obsolete sources, reuses unchanged documents, and preserves competing facts", async () => {
  const b = { ...source, id: "b", sentences: ["different"] };
  const first = await refreshGraph([], [source, b], "v1", async () => [[[0, "born", 1]], [[0, "born", 2]]]);
  expect(reconcileGraph(first, rules).nodes.size).toBe(6);
  const identified = [source, b].map((s) => ({ ...s, entities: s.entities.map((e, i) => (i === 0 ? { ...e, verifiedId: "x" } : e)) }));
  const second = await refreshGraph(first, identified, "v1", async () => {
    throw Error("unexpected call");
  });
  expect(reconcileGraph(second, rules).potentialConflicts).toHaveLength(1);
  const third = await refreshGraph(second, [identified[1]], "v1", async () => {
    throw Error("unexpected call");
  });
  expect(reconcileGraph(third, rules).potentialConflicts).toHaveLength(0);
  await expect(refreshGraph(third, identified, "v2", async () => [])).rejects.toThrow("Incomplete");
});
it("invalidates cached links on a model change and rejects invalid identities", async () => {
  const { updateLinkedClaims } = await import("../server/modules/evidence/linkedClaims.ts");
  const schema = {
    baseIri: "urn:test:",
    prefixes: {},
    classes: [],
    dataProps: [],
    subClassOf: {},
    objectProps: [{ uri: "part", kind: "object" as const, domain: [], range: [] }],
  };
  const result = await updateLinkedClaims([], [source], schema, "m", async () => '{"doc0":[[0,0,1]]}');
  expect(result.graph.edges[0].property).toBe("part");
  const replay = await updateLinkedClaims(JSON.parse(JSON.stringify(result.snapshot)), [source], schema, "m", async () => {
    throw Error("cache miss");
  });
  expect(replay.graph.edges).toEqual(result.graph.edges);
  await expect(updateLinkedClaims(result.snapshot, [source], schema, "v2", async () => '{"doc0":[[0,0,30]]}')).rejects.toThrow(
    "Invalid reference",
  );
});
it("keeps all document provenance on verified cross-document links", async () => {
  const entities = source.entities.map((e, i) => ({ ...e, verifiedId: "ref" + i }));
  const docs = ["a", "b"].map((id) => ({ ...source, id, entities }));
  const state = await refreshGraph([], docs, "test", async (batch) => {
    expect(batch.length).toBe(1);
    return [links];
  });
  const graph = reconcileGraph(state, rules);
  expect(graph.nodes.size).toBe(3);
  expect(graph.edges.every((e) => e.sources.length === 2)).toBe(true);
  const [first, second] = state;
  const revised = await refreshGraph(state, [first.source, { ...second.source, sentences: ["changed"] }], "test", async (batch) => {
    expect(batch.map((s) => s.id)).toEqual(["b"]);
    return [[]];
  });
  expect(reconcileGraph(revised, rules).edges.every((e) => e.sources.length === 1)).toBe(true);
});
