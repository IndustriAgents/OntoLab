// Fixed local workload; run against a built SPA. Measurements exclude fixture creation.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import type { CorpusPlan } from "../shared/contracts/corpus";
import type { Project, RunView } from "../shared/contracts/project";
process.env.REVIEWED_SAMPLE = "1";
process.env.MOCK_LLM = "1";
process.env.EMBEDDINGS_BACKEND = "hash";
process.env.NLI_BACKEND = "off";
const { startApp } = await import("../tests/helpers.ts");
const { createLocalStore } = await import("../server/store/local.ts");
const { startWorker } = await import("../server/worker.ts");
const { newId, silentLogger } = await import("../server/services/context.ts");
const { contentHash, contentStats } = await import("../server/modules/ontology/ontology.ts");
const app = await startApp({ distDir: resolve("dist") });
const browser = await chromium.launch();
const user = { id: "benchmark" };
const local = createLocalStore(app.dataDir);
const c = app.as(user.id),
  store = local.forUser(user);
const elapsed = (start: number) => Math.round(performance.now() - start);
try {
  const { project, graphId, revisionId } = (
    await c.json<{ project: Project; graphId: string; revisionId: string }>("POST", "/api/projects/sample/reviewed")
  ).body;
  const saved = (await store.revisions.get(graphId, revisionId))!;
  const { content, ...meta } = saved;
  const context = await browser.newContext({ extraHTTPHeaders: { "x-test-user": user.id } });
  for (const copies of [1, 10, 40]) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => console.error(e));
    const session = await context.newCDPSession(page);
    const individuals = Array.from({ length: copies }, (_, n) =>
      content.abox!.individuals.map((i) => ({
        ...i,
        id: i.id + "-" + n,
        label: i.label + " " + n,
        objectProperties: i.objectProperties?.map((o) => ({ ...o, targetId: o.targetId + "-" + n })),
      })),
    ).flat();
    const data = { ...content, abox: { individuals } };
    const id = newId("rev");
    const stats = contentStats(data);
    await store.revisions.create(
      { ...meta, id, parentId: revisionId, number: null, status: "draft", contentHash: contentHash(data), stats },
      data,
    );
    const url = app.url + "/p/" + graphId + "/explore?rev=" + id;
    const start = performance.now();
    await page.goto(url);
    const input = page.getByPlaceholder("Find an individual");
    await input.waitFor();
    const graphMs = elapsed(start);
    const search = performance.now();
    await input.fill("Roma " + (copies - 1));
    await page.locator("#graph-match-0").click();
    const searchMs = elapsed(search);
    const near = performance.now();
    await page.getByText("Show what’s around it").click();
    await page.getByLabel("Links away").waitFor();
    const neighborhoodMs = elapsed(near);
    const table = performance.now();
    await page.locator(".explore-head").getByText("Table", { exact: true }).click();
    await page.locator(".atable tbody tr").first().waitFor();
    const tableMs = elapsed(table);
    // Remove the neighbourhood filter by reopening the table directly.
    const load = performance.now();
    await page.goto(url + "&view=table");
    await page.locator(".atable tbody tr").first().waitFor();
    const fullTableMs = elapsed(load);
    const rows = await page.locator(".atable tbody tr").count();
    const nodes = await page.locator("*").count();
    const heap = await session.send("Runtime.getHeapUsage");
    const bytes = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .reduce((n, r) => n + (r.name.includes("/api/") ? (r as PerformanceResourceTiming).decodedBodySize : 0), 0),
    );
    const filter = performance.now();
    await page.getByLabel("Filter individuals").fill("roma-" + (copies - 1));
    await page.locator("#row-roma-" + (copies - 1)).waitFor();
    assert.equal(await page.locator(".atable tbody tr").count(), 1);
    console.log({
      assertions: stats.assertions,
      graphMs,
      searchMs,
      neighborhoodMs,
      tableMs,
      fullTableMs,
      rows,
      nodes,
      heapMB: Math.round(heap.usedSize / 1e6),
      bytes,
      filterMs: elapsed(filter),
    });
    await page.getByLabel("Filter individuals").clear();
    await page.locator("#row-roma-0").waitFor();
    if (individuals.length > 25) {
      assert.equal(rows, 25);
      assert(nodes < 15000, "Too many table nodes");
      const pager = page.getByRole("navigation", { name: "Individual pages" });
      await pager.getByText("Next").click();
      await page.locator("#row-" + individuals[25].id).waitFor();
      await pager.getByText("Previous").click();
      await page.locator("#row-roma-0").waitFor();
      const last = individuals.at(-1)!;
      await page.goto(url + "&view=table&sel=" + last.id);
      await page.locator("#row-" + last.id + ".is-selected").waitFor();
    }
    await page.close();
  }
  for (let i = 1; i < 20; i++) {
    const result = await c.json<{ corpus: Project }>("POST", "/api/projects/" + project.id + "/corpora", {
      name: "Menu " + i,
      provider: "mock",
      model: "mock-1",
    });
    assert.equal(result.status, 201);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => console.error(e));
  const start = performance.now();
  await page.goto(app.url + "/p/" + project.id + "/graphs");
  await page.getByRole("link", { name: "Explore version 1" }).waitFor();
  await page.waitForFunction(
    () =>
      performance.getEntriesByType("resource").some((r) => r.name.includes("graph-results")) ||
      performance.getEntriesByType("resource").filter((r) => r.name.endsWith("/revisions")).length >= 21,
  );
  const requests = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((r) => r.name.includes("/api/"))
      .map((r) => ({ name: r.name, bytes: (r as PerformanceResourceTiming).decodedBodySize })),
  );
  console.log({
    workspaces: 20,
    listMs: elapsed(start),
    requests: requests.length,
    bytes: requests.reduce((n, r) => n + r.bytes, 0),
    revisionLists: requests.filter((r) => r.name.endsWith("/revisions")).length,
  });
  assert.equal(requests.filter((r) => r.name.endsWith("/revisions")).length, 1);
  assert.equal(requests.filter((r) => r.name.includes("graph-results")).length, 1);
  // Add a 21st graph and ensure the second page and its scoped links survive reload.
  const more = await c.json<{ corpus: Project }>("POST", "/api/projects/" + project.id + "/corpora", {
    name: "Overflow",
    provider: "mock",
    model: "mock-1",
  });
  assert.equal(more.status, 201);
  await page.reload();
  await page.getByRole("navigation", { name: "Graph pages" }).getByText("Next").click();
  await page.waitForURL("**/graphs?page=2");
  await page.getByText("Page 2 of 2").waitFor();
  const lastCard = page.locator(".corpus-card h2").first();
  const lastName = await lastCard.innerText();
  await page.reload();
  await page.getByText("Page 2 of 2").waitFor();
  assert.equal(await lastCard.innerText(), lastName);
  await page.getByPlaceholder("Search by name…").fill("Overflow");
  await page.locator(".corpus-card h2").getByText("Overflow").waitFor();
  assert.equal(await page.locator(".corpus-card").count(), 1);
  const ev = performance.now();
  const reference = content.abox!.individuals[0].evidence![0];
  const res = await c.get("/api/projects/" + graphId + "/corpus/evidence?run=" + reference.runId + "&document=" + reference.documentId);
  assert.equal(res.status, 200);
  console.log({ evidenceBytes: (await res.arrayBuffer()).byteLength, evidenceMs: elapsed(ev) });

  // Exercise fan-in on real parsed sources. Inference is the offline test provider.
  const workspace = more.body.corpus.id;
  const cp = "/api/projects/" + workspace + "/corpus";
  for (let n = 0; n < 12; n++) {
    const source = await c.upload(
      cp + "/documents",
      "lunch-" + n + ".txt",
      "Roma is a Margherita with tomato and mozzarella on a thin base. Menu " + n + ".",
      false,
    );
    assert.equal(source.status, 201);
  }
  for (let n = 0; n < 12; n++) if (!(await app.processDocuments())) break;
  const plan = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
  assert.equal(plan.processDocumentIds.length, 12);
  const started = performance.now();
  const { run } = (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash: plan.hash })).body;
  const worker = startWorker(local, silentLogger, { autoStart: false, now: () => app.clock.now })!;
  const dispatched = performance.now();
  try {
    await worker.tick();
  } finally {
    await worker.stop();
  }
  const done = await store.runs.get(workspace, run.id);
  assert.equal(done?.status, "ready_for_review");
  const result = await store.revisions.get(workspace, done!.resultRevisionId!);
  const support = new Set(result!.content.abox!.individuals.find((i) => i.id === "margherita")!.origins!.map((o) => o.documentId));
  assert.equal(support.size, 12);
  console.log({
    sourcesPerEntity: support.size,
    submitMs: Math.round(dispatched - started),
    workerMs: elapsed(dispatched),
    attempts: done!.attempts,
    steps: done!.steps.length,
    model: "offline mock",
    serverHeapMB: Math.round(process.memoryUsage().heapUsed / 1e6),
  });
} finally {
  await browser.close();
  await app.close();
}
