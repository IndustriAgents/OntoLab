// Offline fixture builder. The application only imports the frozen bundle.
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import type { CorpusPlan } from "../shared/contracts/corpus";
import { writeFile } from "node:fs/promises";
import type { ProjectArchive, RevisionWithContent, RunView } from "../shared/contracts/project";
import { listFacts } from "../shared/ontology/factReview";

import { parseABoxTurtle } from "../shared/ontology/aboxFromTurtle";
import { startWorker } from "../server/worker";
import { createLocalStore } from "../server/store/local";
import { silentLogger } from "../server/services/context";
import { it, vi } from "vitest";
import * as structured from "../server/integrations/llm/structured";
import { startApp, driveRun } from "./helpers";
import { seedPizza, fixture } from "./pizzaFixture";

// Rebuild with BUILD_PIZZA_SAMPLE=1 npx vitest run tests/buildPizzaSample.test.ts
it.each(["browser", "worker"])("checks the exact Pizza teaching graph through %s advancement", async (mode) => {
  const ns = "http://example.org/pizza#";
  const lunch = fixture("lunch.txt").trim(),
    dinner = fixture("dinner.txt").trim();
  const extra = "Garden is a Margherita with tomato and mozzarella on a deep base.";
  const calls = vi.spyOn(structured, "callStructured").mockImplementation(async (call) => {
    assert.equal(call.toolName, "emit_abox");
    const text = call.docs?.map((d) => d.text).join(" ") ?? "";
    const individuals = [];
    for (const [quote, label, kind, base] of [
      [lunch, "Roma", "Margherita", "ThinBase"],
      [dinner, "Brooklyn", "American", "DeepBase"],
      [extra, "Garden", "Margherita", "DeepBase"],
    ]) {
      if (!text.includes(quote)) continue;
      const ingredients = [base, "Tomato", "Mozzarella", ...(label === "Brooklyn" ? ["Pepperoni"] : [])];
      individuals.push({
        id: label.toLowerCase(),
        label,
        classUri: ns + kind,
        sourceEvidence: quote,
        objectProperties: ingredients.map((i) => ({
          propUri: ns + (i === base ? "hasBase" : "hasTopping"),
          targetId: i.toLowerCase(),
          quote,
        })),
      });
      for (const item of ingredients)
        if (!individuals.some((i) => i.id === item.toLowerCase()))
          individuals.push({ id: item.toLowerCase(), label: item.replace("Base", " base"), classUri: ns + item, sourceEvidence: quote });
    }
    assert.ok(individuals.length, text);
    return { data: { individuals, relations: [] }, usage: { input_tokens: 0, output_tokens: 0 } };
  });
  const app = await startApp();
  const worker =
    mode === "worker" ? startWorker(createLocalStore(app.dataDir), silentLogger, { autoStart: false, now: () => app.clock.now }) : null;
  if (mode === "worker") assert(worker);
  try {
    const { c, graph, cp, path } = await seedPizza(app);
    async function extract() {
      const { hash } = (await c.json<{ hash: string }>("POST", cp + "/plan", {})).body;
      const { run } = (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash })).body;
      if (worker) await worker.tick();
      const done = worker
        ? (await c.json<{ run: RunView }>("GET", path + "/runs/" + run.id)).body.run
        : await driveRun(c, graph.id, run.id);
      assert.equal(done.status, "ready_for_review");
      return (await c.json<{ revision: RevisionWithContent }>("GET", path + "/revisions/" + done.resultRevisionId)).body.revision;
    }
    const draft = await extract();
    const facts = listFacts(draft.content.abox!);
    assert.equal(facts.length, 14);
    assert(facts.every((f) => f.status === "candidate" && f.evidence.length));
    const links = facts.filter((f) => f.kind === "link");
    assert.deepEqual(
      links.map((f) => [f.individualId, f.propUri, f.targetId]).sort(),
      [
        ["roma", ns + "hasBase", "thinbase"],
        ["roma", ns + "hasTopping", "mozzarella"],
        ["roma", ns + "hasTopping", "tomato"],
        ["brooklyn", ns + "hasBase", "deepbase"],
        ["brooklyn", ns + "hasTopping", "tomato"],
        ["brooklyn", ns + "hasTopping", "pepperoni"],
        ["brooklyn", ns + "hasTopping", "mozzarella"],
      ].sort(),
    );
    for (const f of links) assert.equal(f.evidence[0].quote, f.individualId === "roma" ? lunch : dinner);
    const url = path + "/revisions/" + draft.id;
    const publishable = async () => {
      const exportFile = await c.get(url + "/export?scope=abox&ack=1&provenance=none");
      assert.equal(exportFile.status, 200);
      return listFacts(parseABoxTurtle(await exportFile.text())).filter((f) => f.kind === "link");
    };
    const query = async () => {
      const result = await c.json("POST", url + "/sparql", { sparql: `SELECT ?pizza ?base WHERE { ?pizza <${ns}hasBase> ?base }` });
      assert.equal(result.status, 200);
      return JSON.stringify(result.body);
    };
    assert.equal((await publishable()).length, 0);
    assert(!(await query()).includes("thinbase"));
    const rejected = links.find((f) => f.targetId === "deepbase")!;
    assert.equal(
      (
        await c.json("POST", url + "/facts/review", {
          decisions: facts.map((f) => ({
            key: f.key,
            status: mode === "worker" && f === rejected ? "rejected" : "accepted",
            reason: "Synthetic sample decision",
          })),
        })
      ).status,
      200,
    );
    assert.equal((await c.json("POST", url + "/commit", { acknowledgedWarnings: true })).status, 200);
    const exported = await publishable();
    assert.equal(exported.length, mode === "worker" ? 6 : 7);
    assert(exported.some((f) => f.targetId === "thinbase"));
    assert.equal(
      exported.some((f) => f.targetId === "deepbase"),
      mode === "browser",
    );
    const rows = await query();
    assert(rows.includes("thinbase"));
    assert.equal(rows.includes("deepbase"), mode === "browser");
    const plan = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const source = plan.sources.find((s) => s.member.name === "dinner.txt")!;
    assert.equal((await c.upload(cp + "/documents?member=" + source.member.id, "dinner-v2.txt", dinner + "\n" + extra, false)).status, 201);
    await app.processDocuments();
    const next = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    assert.equal(next.reused, 1);
    assert.equal(next.processDocumentIds.length, 1);
    const update = await extract();
    const previous = rejected.evidence[0];
    const snapshot = await c.json("GET", cp + "/evidence?run=" + previous.runId + "&document=" + previous.documentId);
    assert.equal(snapshot.status, 200);
    assert(JSON.stringify(snapshot.body).includes(dinner));
    assert(!JSON.stringify(snapshot.body).includes(extra));
    assert.deepEqual(await publishable(), exported);
    if (mode === "worker") return;
    assert.equal(update.content.corpus!.losses.length, 0);
    assert.ok(listFacts(update.content.abox!).some((f) => f.status === "candidate"));
    const archive: ProjectArchive = JSON.parse(gunzipSync(Buffer.from(await (await c.get(path + "/archive")).arrayBuffer())).toString());
    archive.project.name = "Pizza menus · Reviewed sample";
    archive.project.purpose = "Synthetic example with preassigned decisions and a menu update to review.";
    const child = archive.corpora![0];
    child.project.name = "Pizza menus";
    child.project.settings.corpus!.parentName = archive.project.name;
    for (const scope of [archive, child]) {
      delete scope.project.settings.provider;
      delete scope.project.settings.model;
    }
    // The teaching decisions are synthetic. Preserve real user decisions made after import.
    const json = JSON.stringify(archive, (key, value) => (key === "by" && value === "user" ? "auto" : value));
    assert(!json.includes('"by":"user"'));
    if (process.env.BUILD_PIZZA_SAMPLE === "1") await writeFile("samples/pizza-v1.json.gz", gzipSync(json));
  } finally {
    await worker?.stop();
    calls.mockRestore();
    await app.close();
  }
});
