import { sharedRelationCatalogue, compactRelationSchema } from "../server/modules/extraction/compactRelationSchema.ts";
import { afterEach, expect, it, vi } from "vitest";
import { scheduledDecision } from "../server/decisions/client.ts";
import { documentContinuity, reconciliationNotes, endpointContext } from "../server/modules/documents/documentContinuity.ts";
import { fuseTerms } from "../server/modules/retrieval/hybridRanking.ts";
import { retrieveSchema } from "../server/modules/extraction/schemaRetrieval.ts";
import { hashEmbedder } from "../server/ml/embeddings.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
afterEach(() => {
  vi.unstubAllEnvs();
});
it("keeps literal matches even with poor semantic similarity", () => {
  const ranks = fuseTerms("Rated voltage", ["Power", "ratedVoltage"], [1, 0]);
  expect(ranks[1].score).toBeGreaterThan(ranks[0].score);
  expect(ranks[0].lexicalRank).toBeNull();
  expect(() => fuseTerms("", ["x"], [])).toThrow();
});
it("retains the original selection on overflow and records label-only expansion", async () => {
  const schema = parseTBox(
    "@prefix owl: <http://www.w3.org/2002/07/owl#> .\n" +
      Array.from({ length: 12 }, (_, i) => "<urn:term" + i + "> a owl:Class .").join("\n"),
  );
  expect(schema.classes).toHaveLength(12);
  for (const term of schema.classes) term.comment = "a".repeat(500);
  const select = (hybridBytes?: number) => retrieveSchema(schema, "terms", hashEmbedder, "hybrid-test", { force: true, k: 1, hybridBytes });
  const baseline = await select();
  expect((await select(1)).tbox).toEqual(baseline.tbox);
  const medium = await select(Buffer.byteLength(JSON.stringify(schema)) - 1000);
  expect(medium.technical?.parameters.route).toBe("all labels");
  expect(medium.tbox.classes).toHaveLength(12);
  expect(medium.tbox.classes.filter((c) => c.comment)).toHaveLength(2);
  expect((await select(100000)).full).toBe(true);
  expect(schema.classes.every((c) => c.comment)).toBe(true);
});
it("limits concurrent decisions, cancels waiters and releases slots after failure", async () => {
  vi.stubEnv("ONTOLAB_DECISION_CONCURRENCY", "1");
  const signal = new AbortController().signal;
  const cancel = new AbortController();
  const order: number[] = [];
  const first = scheduledDecision(async () => {
    order.push(1);
    throw Error("busy");
  }, signal);
  const second = scheduledDecision(async () => order.push(2), cancel.signal);
  const third = scheduledDecision(async () => order.push(3), signal);
  cancel.abort();
  expect(order).toEqual([1]);
  const done = await Promise.allSettled([first, second, third]);
  expect(done.map((r) => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  expect(order).toEqual([1, 3]);
});
it("groups ambiguous identities without leaking quotes across documents", () => {
  const subjects = ["a", "b"].map((id) => ({
    id,
    classUri: "urn:City",
    label: "York",
    evidence: [{ documentId: id, status: "verified" as const, quote: "York " + id }],
  }));
  const hints = documentContinuity(subjects, "a", "York is mentioned");
  expect(hints).toContain('"ambiguous":true');
  expect(hints).toContain("York a");
  expect(hints).not.toContain("York b");
  expect(documentContinuity(subjects, "a", "York", 10)).toBeUndefined();
  expect(documentContinuity(subjects, "c", "York")).toBeUndefined();
});
it("checks a disputed edge once and leaves its evidence for review", () => {
  const ref = {
    documentId: "doc",
    status: "unverified" as const,
    quote: "Roma has mozzarella.",
    mentions: { subject: "Roma", object: "mozzarella" },
  };
  const edge = { propUri: "has", targetId: "m", evidence: [ref] };
  const nodes = [{ id: "r", classUri: "Pizza", objectProperties: [edge, edge] }];
  expect(reconciliationNotes(nodes, "doc", ref.quote)).toEqual([expect.stringContaining("offsets 0")]);
  expect(reconciliationNotes(nodes, "doc", ref.quote.repeat(2))).toEqual([expect.stringContaining("no unique")]);
  expect(reconciliationNotes(nodes, "other", ref.quote)).toEqual([]);
  expect(ref.status).toBe("unverified");
});
it("shares endpoint constraints only for truly homogeneous schemas", () => {
  const schema = parseTBox("@prefix owl: <http://www.w3.org/2002/07/owl#> . <urn:Entity> a owl:Class .");
  schema.objectProps = Array.from({ length: 100 }, (_, i) => ({
    uri: "urn:P" + i,
    label: "property " + i,
    kind: "object",
    domain: ["urn:Entity"],
    range: ["urn:Entity"],
  }));
  const local = compactRelationSchema(schema, true)!.schema;
  const catalogue = sharedRelationCatalogue(local)!;
  expect(catalogue).toContain("P99 property 99");
  expect(catalogue).toContain("both domain and range");
  local.objectProps[0].functional = true;
  expect(sharedRelationCatalogue(local)).toBeUndefined();
  delete local.objectProps[0].functional;
  local.objectProps[0].range = [];
  expect(sharedRelationCatalogue(local)).toBeUndefined();
});
it("recovers both endpoints only inside a single uniquely anchored sentence", () => {
  const text = "Rush toured with band member Alex Lifeson.";
  const q = "band member Alex Lifeson.";
  expect(endpointContext(text, q, "Alex Lifeson", "Rush")).toEqual({ start: 0, end: text.length });
  expect(endpointContext(text + " " + text, q, "Alex Lifeson", "Rush")).toBeUndefined();
  expect(endpointContext("Rush toured. A " + q, q, "Alex Lifeson", "Rush")).toBeUndefined();
  expect(endpointContext("Rush toured.\n\nA " + q, q, "Alex Lifeson", "Rush")).toBeUndefined();
});
