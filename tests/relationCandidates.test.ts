import { describe, it, expect } from "vitest";
import {
  resolveReview,
  candidateExtractor,
  overflowReview,
  reviewPacket,
  supportedImplications,
  compileCandidates,
  planReview,
  planRelationReview,
  verifiedCandidates,
} from "../server/modules/extraction/relationCandidates.ts";
const source = {
  id: "Pizza",
  sentences: ["Roma has cheese", "Also tomato"],
  entities: ["Pizza", "Topping", "Topping"].map((type, i) => ({ type, names: [String(i)], sentences: [i === 2 ? 1 : 0] })),
};
const profile = { head: "Pizza", tail: "Topping", property: "hasTopping" };
const generate = compileCandidates([profile, { ...profile, tail: "*" }]);
describe("candidate extraction", () => {
  it("deduplicates compatible pairs and preserves cross-sentence mentions", () => {
    const all = [...generate(source)];
    expect(all.map((c) => c.link)).toEqual([
      [0, "hasTopping", 1],
      [0, "hasTopping", 2],
    ]);
    expect(all.map((c) => c.anchors)).toEqual([[0], [0, 1]]);
  });
  it("keeps local predictions, verification, and deferral separate", () => {
    const pool = generate(source, (l) => (l[2] === 1 ? 0.92 : 0.4));
    const p = planReview(pool, 1, 0.8);
    expect(p.local.length).toBe(1);
    expect(verifiedCandidates([p], "[[0,0]]")[0].map((c) => c.link)).toEqual([[0, "hasTopping", 2]]);
    for (const bad of ["[]", "[[1]]", "[[-1]]", '[["0"]]']) expect(() => verifiedCandidates([p], bad)).toThrow();
    expect(planReview(generate(source), 0).deferred).toBe(2);
    expect(planReview(generate(source), 1).review[0].link[2]).toBe(1);
    expect(() =>
      planReview(
        generate(source, () => NaN),
        2,
      ),
    ).toThrow();
    expect(() => planReview(generate(source), -1)).toThrow();
  });
});

it("preserves valid verification IDs while reporting invalid IDs on request", () => {
  const p = planReview(generate(source), 1);
  const rejected: unknown[] = [];
  expect(verifiedCandidates([p], "[[0,99]]", (_, id) => rejected.push(id))[0]).toHaveLength(1);
  expect(rejected).toEqual([99]);
});
it("requires validation support and preserves parent provenance", () => {
  const rule = { head: "Pizza", tail: "Topping", from: "hasTopping", to: "ingredient", matches: 28, observations: 30 };
  expect(supportedImplications(source, [[0, "hasTopping", 1]], [rule])).toEqual([
    { link: [0, "ingredient", 1], parents: [[0, "hasTopping", 1]], anchors: [] },
  ]);
  expect(supportedImplications(source, [[0, "hasTopping", 1]], [{ ...rule, matches: 12 }])).toEqual([]);
});
it("keeps the original endpoint types and provenance when learning an inverse direction", () => {
  const parent: [number, string, number] = [0, "hasTopping", 1];
  const rule = { head: "Pizza", tail: "Topping", from: "hasTopping", to: "usedIn", matches: 50, observations: 50, reverse: true };
  const chain = { ...rule, head: "Topping", tail: "Pizza", from: "usedIn", to: "ingredient" };
  expect(supportedImplications(source, [parent], [rule, chain], 1)).toEqual([
    { link: [1, "usedIn", 0], parents: [parent], anchors: [] },
  ]);
  expect(supportedImplications(source, [parent, [1, "usedIn", 0]], [rule], 1)).toEqual([]);
  expect(supportedImplications(source, [parent], [{ ...rule, matches: 49 }], 1)).toEqual([]);
  expect(supportedImplications(source, [parent], [{ ...rule, head: "Topping" }], 1)).toEqual([]);
});
it("keeps suggestions below the score floor separate from predicted links", () => {
  const plan = planReview(
    generate(source, () => 0.15),
    2,
    0.6,
  );
  const { documents, rejected } = resolveReview([plan], "[[0,99]]", 0.3);
  expect(documents[0].verified).toEqual([]);
  expect(documents[0].suggestions).toHaveLength(1);
  expect(rejected).toEqual([{ row: 0, id: 99 }]);
});
it("isolates IDs when a document is omitted, deduplicates results and rejects invented links", () => {
  const plan = planReview(generate(source), 2);
  const packet = reviewPacket([source, source], [plan, plan], { hasTopping: "has topping" });
  expect(packet.prompt).toContain("102=0 hasTopping 1");
  const result = packet.resolve('[102,102,900,"102"]');
  expect(result.documents[0].verified).toEqual([]);
  expect(result.documents[1].verified.map((c) => c.link)).toEqual([[0, "hasTopping", 1]]);
  expect(result.rejected).toEqual([900]);
  const quoted = packet.resolve('["102","0102"," 102","102.0"]');
  expect(quoted.documents[1].verified).toHaveLength(1);
  expect(quoted.rejected).toEqual(["0102", " 102", "102.0"]);
  expect(() => packet.resolve("{}")).toThrow();
});
it("respects the token reserve, keeping local suggestions when no verification fits", async () => {
  const extract = candidateExtractor({
    classes: [],
    dataProps: [],
    baseIri: "",
    prefixes: {},
    subClassOf: {},
    objectProps: [{ uri: "hasTopping", kind: "object", domain: ["Pizza"], range: ["Topping"] }],
  });
  const options = {
    limit: 1,
    classifier: { score: (_: unknown, l: [number, string, number]) => (l[2] === 1 ? 0.92 : 0.35), minimum: 0.25, threshold: 0.8 },
    budget: { tokens: 99, reserveOutput: 10, countInput: () => 90 },
    send: async (_: string, limit: number) => {
      expect(limit).toBe(10);
      return "[100]";
    },
  };
  const blocked = await extract([source], options);
  expect(blocked.sent).toBe(false);
  expect(blocked.documents[0].local).toHaveLength(1);
  expect(blocked.documents[0].deferred).toBe(1);
  options.budget.tokens++;
  const verified = await extract([source], options);
  expect(verified.sent).toBe(true);
  expect(verified.documents[0].verified[0].link[2]).toBe(2);
});
it("uses optional type priors only when an explicit classifier is absent", () => {
  const ranked = compileCandidates([
    { ...profile, frequency: 0.05 },
    { ...profile, property: "contains", frequency: 0.9 },
  ]);
  expect(planReview(ranked(source), 1).review[0].link[1]).toBe("contains");
  expect(
    planReview(
      ranked(source, (l) => (l[1] === "hasTopping" ? 0.9 : 0)),
      1,
    ).review[0].link[1],
  ).toBe("hasTopping");
});

describe("relation-specific review budgets", () => {
  const rules = new Map([
    ["common", { threshold: 0.85, minimum: 0.3 }],
    ["rare", { threshold: 0.91, minimum: 0.25, priority: true, cue: /cheese/i }],
  ]);
  const pool = [
    { link: [0, "common", 1] as [number, string, number], score: 0.79, anchors: [0] },
    { link: [0, "common", 2] as [number, string, number], score: 0.75, anchors: [0, 1] },
    { link: [0, "rare", 1] as [number, string, number], score: 0.13, anchors: [0] },
  ];
  it("allows recovery only for joint mentions and never promotes a cue to a fact", () => {
    const p = planRelationReview(source, pool, 2, rules);
    expect(p.review.map((c) => c.link[1])).toEqual(["rare", "common"]);
    expect(p.deferred).toBe(1);
    expect(p.local).toHaveLength(0);
    const other = { ...pool[2], link: [0, "rare", 2] as [number, string, number], anchors: [0, 1] };
    expect(planRelationReview(source, [other], 1, rules).review).toEqual([]);
  });
  it("keeps local thresholds independent and respects a zero budget", () => {
    const scored = pool.map((c) => ({ ...c, score: 0.88 }));
    const p = planRelationReview(source, scored, 0, rules);
    expect(p.local).toHaveLength(2);
    expect(p.deferred).toBe(1);
    expect(p.review).toHaveLength(0);
    expect(() => planRelationReview(source, pool, 2, new Map([["rare", { minimum: 0.8, threshold: 0.5 }]]))).toThrow();
  });
});
it("limits batch recovery to unseen links with enough room for the packet", () => {
  const all = [...generate(source)];
  const p = planReview(all, 1);
  const labels = { hasTopping: "has topping" };
  const packet = overflowReview([source], [p], [all], labels, 1, 10000)!;
  expect(packet.count).toBe(1);
  expect(packet.resolve("[100]").documents[0].verified[0].link).toEqual(all[1].link);
  expect(overflowReview([source], [p], [all], labels, 1, packet.prompt.length - 1)).toBeUndefined();
  expect(overflowReview([source], [p], [all], labels, 0, 10000)).toBeUndefined();
});
it("restores only strong candidates dropped by the cap", () => {
  const plan = planRelationReview(
    source,
    generate(source, (l) => (l[2] === 1 ? 0.6 : 0.5)),
    1,
    new Map([["hasTopping", { threshold: 0.8, minimum: 0.3, deferredThreshold: 0.45 }]]),
  );
  expect(plan.local.map((c) => c.link[2])).toEqual([2]);
  expect(plan.review.map((c) => c.link[2])).toEqual([1]);
  expect(plan.deferred).toBe(0);
});
