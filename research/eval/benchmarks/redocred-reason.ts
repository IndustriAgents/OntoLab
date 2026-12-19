// Read text-surface predictions only. Reference clusters and labels stay in the scorer.
import { readFileSync } from "node:fs";
import { parseTBox } from "../../../src/lib/ontology/tboxParser.ts";
import { AxiomSet, addTBoxAxioms } from "../../../src/lib/ontology/reasoner/axioms.ts";
import { reasonRL } from "../../../src/lib/ontology/reasoner/rl.ts";

const prefix = "http://www.wikidata.org/prop/direct/";
const rules = parseTBox(readFileSync("research/benchmarks/tracks/knowledge-graph-extraction/re-docred/family-rules.ttl", "utf8"), undefined, {
  reasoning: true,
});
type Input = { properties: string[]; triples: [string, string, string][] };
const records: Input[] = JSON.parse(readFileSync(0, "utf8"));
const inferred = records.map(({ properties, triples }) => {
  const axioms = new AxiomSet();
  addTBoxAxioms(axioms, rules);
  for (const [s, p, o] of triples) axioms.add("link", [s, prefix + p, o]);
  const report = reasonRL({ axioms: axioms.list });
  const selected = new Set(properties.map((p) => prefix + p));
  return report.inferredLinks.filter((edge) => selected.has(edge.args[1])).map(({ args: [s, p, o] }) => [s, p.slice(prefix.length), o]);
});
process.stdout.write(JSON.stringify(inferred));
