import { describe, it, expect } from "vitest";
import { hashEmbedder } from "../server/ml/embeddings.ts";
import { expandQuestionEvidence, expandRecordEvidence } from "../server/modules/evidence/expandedEvidence.ts";
import { evidenceWindows, questionWindows } from "../server/modules/evidence/evidenceWindows.ts";
import { recordWindowOptions, recordWindowVersion } from "../research/eval/archived/recordExtraction.ts";
describe("expanded source coverage", () => {
  it("preserves the original source IDs and picks up inflected short keys near the end", () => {
    const lines = ["A record", ...Array(200).fill("unrelated ".repeat(20)), "The laws of X apply."];
    for (const repair of [false, true]) {
      const old = evidenceWindows(lines, ["governingLaw"], repair ? 6500 : 16000, repair);
      const next = expandRecordEvidence(lines, ["governingLaw"], repair);
      expect(old.indices).not.toContain(201);
      expect(next.indices).toEqual(expect.arrayContaining(old.indices));
      expect(next.text).toContain("202 The laws of X apply.");
      expect(next.text.length).toBeLessThanOrEqual(repair ? 8500 : 21500);
    }
  });
  it("respects the character budget and refuses to splice partial lines", () => {
    const lines = ["effective date", "x".repeat(22000), "effective date changed"];
    const result = expandRecordEvidence(lines, ["effectiveDate"]);
    expect(result.indices).toEqual([0, 2]);
    expect(result.text).toBe("1 effective date\n3 effective date changed");
  });
  it("keeps all lexical paragraphs and returns each source index once", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => "Study " + i + " " + "observations ".repeat(30));
    const questions = ["Which study reports observations?"];
    const base = questionWindows(lines, questions, 17500);
    const selected = await expandQuestionEvidence(lines, questions, hashEmbedder);
    expect(selected).toEqual(expect.arrayContaining(base));
    expect(selected).toEqual([...new Set(selected)].sort((a, b) => a - b));
    expect(selected.length).toBeGreaterThan(base.length);
  });
  it("separates cached outputs and leaves the legacy opt-in unchanged", () => {
    expect(recordWindowOptions("off")).toEqual({});
    expect(recordWindowOptions("1")).toEqual({ windowedRecord: true });
    expect(recordWindowVersion(recordWindowOptions("expanded"))).not.toEqual(recordWindowVersion(recordWindowOptions("1")));
    expect(recordWindowVersion()).toEqual([]);
  });
});
