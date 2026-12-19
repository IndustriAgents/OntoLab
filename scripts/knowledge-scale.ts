// Synthetic in-memory benchmark. No generation, network or user data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import { assessChanges } from "../shared/domain/knowledge/assessment.ts";
import { planLookup } from "../server/modules/answers/queryPlanning.ts";
import type { ABoxResult } from "../shared/contracts/abox.ts";

const tbox = parseTBox(readFileSync("tests/fixtures/pizza/published-subset.ttl", "utf8"));
const ns = "http://www.co-ode.org/ontologies/pizza/pizza.owl#";
for (const size of [10000, 100000]) {
  const graph: ABoxResult = { individuals: [] };
  for (let i = 0; i < size / 2; i++) {
    graph.individuals.push(
      { id: "pizza" + i, classUri: ns + "Pizza", objectProperties: [{ propUri: ns + "hasTopping", targetId: "cheese" + i }] },
      { id: "cheese" + i, classUri: ns + "MozzarellaTopping" },
    );
  }
  const start = performance.now();
  const index = assessChanges(graph, tbox);
  const assessed = performance.now();
  assert.equal(index.shared.length, 0);
  assert(index.mergeConflict(["cheese0", "cheese1"]));
  assert(planLookup("How many toppings does pizza0 have?", graph, tbox, ns)?.count);
  const end = performance.now();
  console.log({
    individuals: size,
    links: size / 2,
    assessmentMs: Math.round(assessed - start),
    lookupPlanMs: Math.round(end - assessed),
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  });
}
