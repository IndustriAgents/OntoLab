import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { driveRun, type TestApp } from "./helpers.ts";
import type { Project, ProjectDocument, RevisionWithContent, RunView } from "../shared/contracts/project";
export const fixture = (file: string) => readFileSync(new URL("./fixtures/pizza/" + file, import.meta.url), "utf8");
export async function seedPizza(app: TestApp, { menus = true, owner = "alice" }: { menus?: boolean; owner?: string } = {}) {
  const c = app.as(owner),
    model = { provider: "mock", model: "mock-1" };
  const parent = (
    await c.json<{ project: Project }>("POST", "/api/projects", {
      name: "Pizza",
      settings: { ...model, models: { embeddings: "hash", nli: "off" } },
    })
  ).body.project;
  const root = "/api/projects/" + parent.id;
  const base = (
    await c.json<{ revision: RevisionWithContent }>("POST", root + "/revisions", {
      source: "import",
      content: { modules: [{ name: "pizza.ttl", turtle: fixture("pizza.ttl") }], abox: null, baseIri: "http://example.org/pizza#" },
    })
  ).body.revision;
  assert.equal((await c.json("POST", root + "/revisions/" + base.id + "/commit", { acknowledgedWarnings: true })).status, 200);
  const doc = (await c.upload(root + "/documents", "lunch.txt", fixture("lunch.txt"))).body.document as ProjectDocument;
  const direct = (await c.json<{ run: RunView }>("POST", root + "/runs", { ...model, documentIds: [doc.id] })).body.run;
  const original = await driveRun(c, parent.id, direct.id);
  assert.ok(original.resultRevisionId);
  assert.deepEqual((await c.json("GET", root + "/corpora")).body, { corpora: [] });
  const graph = (await c.json<{ corpus: Project }>("POST", root + "/corpora", { ...model, name: "Menus", ontologyRevisionId: base.id }))
    .body.corpus;
  const path = "/api/projects/" + graph.id,
    cp = path + "/corpus";
  if (menus) for (const file of ["lunch.txt", "dinner.txt"]) await c.upload(cp + "/documents", file, fixture(file), false);
  await app.processDocuments();
  return { c, graph, parent, original, path, cp };
}
