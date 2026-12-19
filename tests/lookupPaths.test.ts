import { it, expect, afterAll } from "vitest";
import { parseTBox } from "../shared/ontology/tboxParser";
import type { RevisionWithContent } from "../shared/contracts/project";
import { projectBackend } from "../server/graphchat/backend";
import { stopSparqlPool } from "../server/modules/answers/sparqlPool";
import { planLookup, lookupAnswer } from "../server/modules/answers/queryPlanning";
afterAll(stopSparqlPool);

it("executes two-hop, count and reverse lookups with only the supporting passages", async () => {
  const base = "https://example.org/";
  const tbox = parseTBox(`@prefix : <https://example.org/> . @prefix owl: <http://www.w3.org/2002/07/owl#> .
 :Item a owl:Class . :hasPart a owl:ObjectProperty . :hasColor a owl:ObjectProperty .`);
  const passages = ["Box has lid", "Lid has red", "Unrelated"].map((text, n) => ({
    chunk: { id: String(n), documentId: "doc", projectId: "project", ordinal: n, text, start: 0, end: text.length },
    where: "doc",
  }));
  const abox = {
    individuals: ["Box", "Lid", "Red"].map((id, n) => ({
      id,
      classUri: base + "Item",
      objectProperties:
        n === 2
          ? []
          : [
              {
                propUri: base + (n ? "hasColor" : "hasPart"),
                targetId: n ? "Red" : "Lid",
                evidence: [{ documentId: "doc", chunkId: String(n), quote: passages[n].chunk.text, status: "verified" as const }],
              },
            ],
    })),
  };
  const rev = { contentHash: "test-paths", content: { modules: [], baseIri: base, abox } } as RevisionWithContent;
  const backend = projectBackend(rev, tbox);
  async function lookup(question: string) {
    const plan = planLookup(question, abox, tbox, base);
    expect(plan).toBeDefined();
    return lookupAnswer(plan!, backend, passages, "Q1");
  }
  const result = await lookup("What is the color of the part of Box?");
  expect(result?.sources).toEqual(passages.slice(0, 2));
  expect(result?.values[0]).toMatch(/Red/i);
  expect((await lookup("How many parts does Box have?"))?.values).toEqual(["1"]);
  expect((await lookup("What has Lid as a part?"))?.sources).toEqual(passages.slice(0, 1));
});
