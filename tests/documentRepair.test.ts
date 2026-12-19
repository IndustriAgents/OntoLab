import { withoutSources } from "../shared/domain/corpusGraph.ts";
import { mergeAboxes } from "../shared/ontology/aboxMerge.ts";
import { describe, it, expect } from "vitest";
import { repairDocumentLinks } from "../server/modules/documents/documentRepair.ts";
import { autoReview } from "../shared/ontology/factReview.ts";
import { recordPlan, supportsDirectRecord } from "../research/eval/archived/recordExtraction.ts";
import { evidenceWindows, questionWindows } from "../server/modules/evidence/evidenceWindows.ts";
import type { ABoxResult } from "../shared/contracts/abox.ts";
import type { TBoxModel } from "../shared/contracts/tbox.ts";
const ns = "urn:test:",
  owner = ns + "Agreement",
  party = ns + "Party",
  predicate = ns + "parties";
const schema: TBoxModel = {
  baseIri: ns,
  prefixes: {},
  classes: [owner, party].map((uri) => ({ uri })),
  subClassOf: {},
  objectProps: [{ uri: predicate, kind: "object", domain: [owner], range: [party] }],
  dataProps: [{ uri: ns + "effectiveDate", kind: "data", domain: [owner], range: ["http://www.w3.org/2001/XMLSchema#string"] }],
};
const ref = {
  runId: "current",
  documentId: "d",
  chunkId: "c",
  quote: "Alpha names Beta",
  status: "verified" as const,
  mentions: { subject: "Alpha", object: "Beta" },
};
function draft(): ABoxResult {
  return {
    individuals: [
      { id: "a", label: "Alpha", classUri: owner },
      { id: "b", label: "Beta", classUri: party, evidence: [{ ...ref, chunkId: "later" }] },
    ],
    unresolved: [{ id: "gap", subjectId: "a", targetId: "old", propUri: predicate, status: "open", evidence: [ref] }],
  };
}
const resolve = (g: ABoxResult) => repairDocumentLinks(g, schema, "current", new Set(["d"]));
describe("cross-window proposals", () => {
  it("restores a unique reference once and never auto-accepts it", () => {
    const g = draft(),
      r = resolve(g);
    expect(r.abox.unresolved).toBeUndefined();
    expect(g.individuals[0].objectProperties).toBeUndefined();
    expect(resolve(r.abox).abox).toEqual(r.abox);
    const review = autoReview(r.abox, [], { gate: "auto-accept", acceptAt: 0, runId: "current", at: "now", skip: r.held });
    expect(review.abox.individuals[0].objectProperties?.[0]).toMatchObject({ targetId: "b", review: { status: "candidate" } });
  });
  it("holds ambiguous names, unrelated sources and stale or dismissed references", () => {
    const g = draft();
    g.individuals.push({ ...g.individuals[1], id: "other" });
    expect(resolve(g).held.size).toBe(0);
    expect(repairDocumentLinks(draft(), schema, "changed", new Set(["d"])).held.size).toBe(0);
    expect(repairDocumentLinks(draft(), schema, "current", new Set(["other"])).held.size).toBe(0);
    const dismissed = draft();
    dismissed.unresolved![0].status = "dismissed";
    expect(resolve(dismissed).held.size).toBe(0);
  });
  it("does not override a human decision or create a second functional value", () => {
    const g = draft();
    g.individuals[0].objectProperties = [{ propUri: predicate, targetId: "b", review: { by: "user", status: "rejected" } }];
    expect(resolve(g).abox).toEqual(g);
    g.individuals[0].objectProperties[0].targetId = "other";
    expect(
      repairDocumentLinks(g, { ...schema, objectProps: [{ ...schema.objectProps[0], functional: true }] }, "current", new Set(["d"])).held
        .size,
    ).toBe(0);
  });
});
it("keeps the original line numbers for a late field and scopes the follow-up", () => {
  const lines = ["Alpha names Beta", ...Array(200).fill("a".repeat(150)), "Effective Date 2026"];
  const source = evidenceWindows(lines, ["effectiveDate"], 2000);
  expect(source.text).toContain("202 Effective Date 2026");
  expect(source.text.length).toBeLessThanOrEqual(2000);
  expect(supportsDirectRecord(schema)).toBe(false);
  const plan = recordPlan(schema, { name: "Test", text: lines.join("\n") }, true)!;
  const fix = plan.request(["effectiveDate"]);
  expect(fix.system).not.toContain("parties=");
  expect(fix.docs[0].text.length).toBeLessThanOrEqual(6500);
  expect(plan.decode({ name: "Alpha", facts: [{ property: "effectiveDate", value: "2026", line: 202 }] })?.count).toBe(1);
});
it("limits question selection to original paragraphs within the source budget", () => {
  const lines = ["title", "abstract", ...Array(50).fill("irrelevant details"), "Markov model"];
  expect(questionWindows(lines, ["Which Markov model?"], 100)).toContain(52);
});
it("invalidates the repaired link on source replacement without deleting reviewed identities", () => {
  const g = draft();
  const [subject, target] = g.individuals;
  subject.objectProperties = [{ propUri: predicate, targetId: "old", evidence: [ref] }];
  const merged = mergeAboxes([{ individuals: [subject] }, { individuals: [target] }]).abox;
  const repaired = resolve(merged);
  expect(repaired.held.size).toBe(1);
  const changed = withoutSources(repaired.abox, new Set(["d"]));
  expect(changed.abox.individuals).toHaveLength(2);
  expect(changed.abox.individuals[0].objectProperties).toBeUndefined();
  expect(changed.losses).toHaveLength(1);
  expect(changed.losses[0].decision).toBe("pending");
  expect(repaired.abox.individuals[0].objectProperties).toHaveLength(1);
});
it("never relies on stale endpoint evidence from an earlier run", () => {
  const g = draft();
  g.individuals[1].evidence = [{ ...ref, runId: "superseded" }];
  expect(resolve(g).held.size).toBe(0);
});
