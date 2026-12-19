// Restore the prior unlocated quotations on the archived graphs and invoke the product repair.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { repairSourceQuotes } from "../archived/quoteRepair.ts";
import type { ABoxResult } from "../../../shared/contracts/abox.ts";

const archive = "research/benchmarks/releases/luna-token-audit/outputs.json.gz";
const rows: Record<
  string,
  {
    evidence: ABoxResult;
    notes: string[];
    calls: { tool: string; usage: { input_tokens: number; output_tokens: number } }[];
  }
> = JSON.parse(gunzipSync(readFileSync(archive)).toString()).compact;
const docs: { id: string; text: string; title: string }[] = JSON.parse(readFileSync("research/eval/results/redocred-retrieval/inputs.json", "utf8"));
const trace = [];
for (const [id, row] of Object.entries(rows)) {
  const calls = row.calls.filter((call) => call.tool === "repair_source_quotes");
  if (!calls.length) continue;
  const doc = docs.find((d) => d.id === id)!;
  const lines = doc.text.split("\n");
  const original = structuredClone(row.evidence);
  const oldQuotes = new Map<string, string>();
  let recordedRefs = 0;
  for (const note of row.notes) {
    const m = /replaced by source 1 lines (\d+)–(\d+); prior unlocated quote: (".*")\. Model-selected/.exec(note);
    if (!m) continue;
    const line = lines.slice(Number(m[1]) - 1, Number(m[2])).join("\n");
    const previous = JSON.parse(m[3]);
    if (oldQuotes.has(line)) assert.equal(oldQuotes.get(line), previous);
    oldQuotes.set(line, previous);
    recordedRefs++;
  }
  const touched = [];
  for (const n of original.individuals) {
    if (n.sourceEvidence && oldQuotes.has(n.sourceEvidence)) n.sourceEvidence = oldQuotes.get(n.sourceEvidence);
    for (const assertion of [n, ...(n.objectProperties ?? [])]) {
      for (const ref of assertion.evidence ?? []) {
        const previous = oldQuotes.get(ref.quote);
        if (!previous) continue;
        touched.push({
          subjectId: n.id,
          ...("propUri" in assertion ? { property: assertion.propUri, targetId: assertion.targetId } : { type: n.classUri }),
          sourceLine: ref.quote,
          originalQuote: previous,
        });
        ref.quote = previous;
      }
    }
  }
  assert.ok(touched.length > 0);
  assert.equal(touched.length, recordedRefs);
  const replay = await repairSourceQuotes(original, [{ name: doc.title, text: doc.text }], { provider: "mock", model: "mock" });
  assert.deepEqual(replay.usage, { input_tokens: 0, output_tokens: 0 });
  assert.deepEqual(replay.abox, row.evidence);
  assert.equal(replay.notes.length, recordedRefs);
  trace.push({
    id,
    title: doc.title,
    touched,
    originalRepairTokens: calls.reduce((sum, { usage }) => sum + usage.input_tokens + usage.output_tokens, 0),
    replayUsage: replay.usage,
    identicalGraph: true,
  });
}
assert.equal(trace.length, 2);
console.log(JSON.stringify(trace, null, 2));
