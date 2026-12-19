import { cases } from "./pizza-menus";
// Explicit, quota-consuming comparison. No user workspace or live project writes.
import { readFileSync } from "node:fs";
import { direct as callLuna, model } from "../research/scripts/luna-trial-cli.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
process.env.MOCK_LLM = "0";
const turtle = readFileSync("tests/fixtures/pizza/published-subset.ttl", "utf8");
const tbox = parseTBox(turtle);
async function direct(texts: string[]) {
  const input = `Extract all explicitly supported individuals and links from these menus using the most specific classes and properties of the supplied ontology. Respect OWL constraints. Use unique IDs across files, reuse them only for the same individual. Return JSON only {"nodes":[{"id":"...","label":"...","type":"class local name","doc":"filename","quote":"verbatim supporting sentence"}],"links":[{"from":"id","property":"property local name","to":"id","doc":"filename","quote":"verbatim supporting sentence"}]}.
${turtle}
${JSON.stringify({ "lunch.md": texts[0], "dinner.md": texts[1] })}`;
  return callLuna(input, { timeoutMs: 180000 });
}
const mode = process.argv[2] ?? "all";
const selected = Object.entries(cases).filter(([key]) => !process.argv[3] || key === process.argv[3]);
if (!selected.length) throw Error("Expected original or contrast");
if (!["direct", "ontolab", "single", "closed", "adaptive", "benchmark", "all"].includes(mode))
  throw Error("Use direct, ontolab, single, closed, adaptive, benchmark or all");
if (mode === "direct" || mode === "all" || mode === "benchmark")
  for (const [name, texts] of selected) {
    const start = performance.now();
    try {
      const response = await direct(texts);
      console.log(JSON.stringify({ name, method: "direct", ms: Math.round(performance.now() - start), ...response }));
    } catch (e) {
      console.error(name, String(e));
      process.exitCode = 1;
    }
  }
for (const method of ["ontolab", "single", "closed", "adaptive"].filter(
  (m) => mode === m || mode === "all" || (mode === "benchmark" && m === "adaptive"),
)) {
  const { extractABox } = await import("../research/eval/archived/extract.ts");
  const { documentPair } = await import("../server/modules/documents/documentPair.ts");
  const { cliUsage } = await import("../server/cli/invoke.ts");
  let calls: unknown[] = [];
  const recordCall = (event: unknown) => {
    calls.push(event);
  };
  cliUsage.subscribe(recordCall);
  for (const [name, texts] of selected) {
    const pair = documentPair();
    const start = performance.now();
    calls = [];
    try {
      const results = await Promise.all(
        texts.map(async (text, index) => {
          const doc = index ? "dinner.md" : "lunch.md";
          const stages: Record<string, unknown> = {};
          const result = await extractABox(
            {
              tbox,
              documents: [{ text, name: doc }],
              proposeTerms: method !== "closed",
              requireEvidence: true,
              reviewAssertions: true,
              reviewRelationPairs: method === "ontolab" || method === "adaptive",
              adaptive: method === "adaptive",
              assertionSubjects: { individuals: [] },
            },
            { provider: "codex-cli", model, pairedSend: pair.sender(index) },
            (stage, data) => {
              if (stage === "raw" || stage === "firstAssembly" || stage === "pairReview") stages[stage] = structuredClone(data);
            },
          ).finally(() => pair.finish());
          return {
            doc,
            ...stages,
            reviewReasons: result.relationTrace?.reviewReasons,
            abox: result.abox,
            notes: result.notes,
            unmatched: result.unmatched,
          };
        }),
      );
      console.log(JSON.stringify({ name, method, ms: Math.round(performance.now() - start), calls, results }));
    } catch (e) {
      console.error(name, String(e));
      process.exitCode = 1;
    }
  }
  cliUsage.unsubscribe(recordCall);
}
