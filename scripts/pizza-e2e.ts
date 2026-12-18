import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { basename, resolve } from "node:path";
import { chromium } from "playwright";
process.env.MOCK_LLM = "1";
process.env.REVIEWED_SAMPLE = "1";
process.env.EMBEDDINGS_BACKEND = "hash";
process.env.NLI_BACKEND = "off";
process.env.PARSER_URL = "";
const { startApp } = await import("../tests/helpers.ts");
const { seedPizza } = await import("../tests/pizzaFixture.ts");
const { createPostgresStore } = await import("../server/store/postgres.ts");
const store = process.env.CORPUS_TEST_DATABASE_URL ? createPostgresStore(process.env.CORPUS_TEST_DATABASE_URL) : undefined;
const owner = "pizza-" + randomUUID();
const app = await startApp({
  store,
  distDir: resolve(process.env.PIZZA_DIST ?? "dist"),
  basePath: process.env.BASE_PATH?.replace(/\/+$/, ""),
});
const browser = await chromium.launch();
try {
  const { parent, graph, original, c } = await seedPizza(app, { menus: false, owner });
  const context = await browser.newContext({ extraHTTPHeaders: { "x-test-user": owner } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  let starts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/corpus/updates")) starts++;
  });
  const root = app.url + "/p/" + parent.id;
  const managed = app.url + "/p/" + graph.id;
  await page.goto(root + "/graphs?ontology=" + graph.settings.corpus!.requestedOntologyRevisionId);
  await page.getByRole("link", { name: /Menus · Open documents/ }).click();
  const files = ["lunch.txt", "dinner.txt"].map((f) => resolve("tests/fixtures/pizza", f));
  const uploads = Promise.all(
    files.map((file) =>
      page.waitForResponse((r) => r.url().endsWith("/corpus/documents") && r.request().headers()["x-file-name"] === basename(file)),
    ),
  );
  await page.locator('input[type="file"][multiple]').first().setInputFiles(files);
  for (const response of await uploads) assert.equal(response.status(), 201);
  await app.processDocuments();
  await page.reload();
  await page
    .getByText(/mock \/ mock-1 · New facts require review/)
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Create knowledge graph", exact: true }).first().click();
  await page.waitForURL(managed + "/explore?rev=*");
  const draft = page.url();
  await page.setViewportSize({ width: 1470, height: 786 });
  const workspace = page.locator(".graph-workspace");
  await workspace.locator("canvas").waitFor();
  await page.mouse.move(1390, 741);
  await page.mouse.wheel(0, 1200);
  await page.waitForFunction(() => {
    const view = document.querySelector(".graph-workspace");
    return view && view.scrollTop > 0 && view.querySelector(".og-stage")!.getBoundingClientRect().bottom <= innerHeight;
  });
  await page.getByRole("link", { name: "Review changes", exact: true }).click();
  await page.getByRole("button", { name: "Inspect evidence", exact: true }).first().click();
  await page
    .getByRole("complementary", { name: "Evidence inspector panel" })
    .locator("mark")
    .filter({ hasText: /Roma|Brooklyn/ })
    .first()
    .waitFor();
  await page.goto(draft);
  await page
    .locator(".graph-review-summary")
    .filter({ hasText: /0\s*accepted facts/ })
    .waitFor();
  await page.reload();
  await page.locator(".graph-review-summary").waitFor();
  const nav = page.getByRole("navigation", { name: "Project navigation" });
  await nav.getByRole("link", { name: "Documents", exact: true }).click();
  await page.waitForURL(root + "/library");
  await page.getByLabel("Search documents").fill("lunch");
  const menus = page.getByRole("region", { name: "Menus", exact: true });
  await menus.getByRole("link", { name: "Inspect" }).click();
  await page.getByRole("dialog", { name: "lunch.txt" }).waitFor();
  assert.ok(page.url().startsWith(managed + "/graph?tab=documents&doc="));
  await page.goBack();
  await page.getByLabel("Search documents").waitFor();
  assert.equal(await page.getByLabel("Search documents").inputValue(), "lunch");
  await nav.getByRole("link", { name: "Review", exact: true }).click();
  await page.waitForURL(root + "/review");
  await page.reload();
  await menus.getByRole("link", { name: "Explore" }).click();
  await page.waitForURL(draft);
  await page.goto(root + "/graphs");
  await page.getByRole("link", { name: "Explore draft" }).click();
  await page.waitForURL(draft);
  await page.goBack();
  await page.getByRole("link", { name: "Open project graph" }).first().click();
  await page.waitForURL(root + "/explore?rev=" + original.resultRevisionId);
  await page.goto(root + "/activity");
  await page.getByRole("link", { name: "Open graph result" }).first().click();
  await page.waitForURL(draft);
  // The legacy shell and a second tab must open the exact same draft without re-extracting.
  process.env.OBJECT_NAVIGATION = "0";
  const old = await context.newPage();
  await old.goto(root + "/graphs");
  await old.getByRole("link", { name: "Explore draft" }).click();
  await old.waitForURL(draft);
  await old.locator(".graph-review-summary").waitFor();
  await old.close();
  process.env.OBJECT_NAVIGATION = "1";
  assert.equal((await c.json<{ runs: unknown[] }>("GET", "/api/projects/" + graph.id + "/runs")).body.runs.length, 1);
  await page.goto(managed + "/explore?rev=" + original.resultRevisionId);
  await page.getByText("Revision unavailable").waitFor();
  const sibling = (
    await c.json<{ corpus: { id: string } }>("POST", "/api/projects/" + parent.id + "/corpora", {
      name: "Lunch specials",
      ontologyRevisionId: graph.settings.corpus!.requestedOntologyRevisionId,
      provider: "mock",
      model: "mock-1",
    })
  ).body.corpus;
  const siblingUrl = app.url + "/p/" + sibling.id + "/graph?tab=documents";
  await page.goto(siblingUrl);
  await page.getByRole("link", { name: "Use project document" }).click();
  await page.getByRole("button", { name: "Add to graph" }).click();
  const dialog = page.getByRole("dialog", { name: "Add to knowledge graph" });
  await dialog.getByText(/SHA-256/).waitFor();
  assert.equal(await dialog.getByLabel("Destination graph").inputValue(), sibling.id);
  await dialog.getByLabel("Destination graph").selectOption(graph.id);
  await dialog.getByText(/Already included/).waitFor();
  await dialog.getByLabel("Destination graph").selectOption(sibling.id);
  const transfer = page.waitForRequest((r) => r.url().endsWith("/documents/from-project"));
  await dialog.getByRole("button", { name: "Add document" }).click();
  assert.deepEqual(Object.keys((await transfer).postDataJSON()).sort(), ["documentId", "expectedChecksum"]);
  await dialog.getByText(/Document added/).waitFor();
  await app.processDocuments();
  await dialog.getByRole("link", { name: "Open graph documents" }).click();
  await page.waitForURL(siblingUrl);
  await page.getByText("lunch.txt", { exact: true }).first().waitFor();
  assert.equal(starts, 1);
  await page.goto(app.url + "/");
  const created = page.waitForResponse((r) => r.url().endsWith("/api/projects/sample/reviewed"));
  await page.getByRole("button", { name: "Open Pizza sample" }).click();
  const example = await (await created).json();
  const exampleGraph = app.url + "/p/" + example.graphId;
  await page.waitForURL(exampleGraph + "/explore?rev=" + example.revisionId + "&sel=roma");
  await page
    .locator(".graph-review-summary")
    .filter({ hasText: /14\s*accepted facts/ })
    .waitFor();
  await page.getByRole("button", { name: "Inspect evidence", exact: true }).first().click();
  await page
    .getByRole("complementary", { name: "Evidence inspector panel" })
    .getByText(/Roma is a Margherita/)
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Close evidence inspector", exact: true }).click();
  await page.getByRole("link", { name: /Review the menu update/ }).click();
  await page.waitForURL(exampleGraph + "/graph?tab=updates&rev=" + example.draftId);
  await page.getByText("Garden", { exact: true }).first().waitFor();
  assert.equal(starts, 1);
  console.log("PASS Reviewed Pizza sample, saved evidence and separate menu proposal");
  console.log("PASS Pizza extraction, draft handoff, reload, history, activity and wrong-scope protection");
} finally {
  await browser.close();
  await app.close();
  if (store) {
    try {
      const data = store.forUser({ id: owner });
      for (const p of await data.projects.list()) await data.projects.delete(p.id);
    } finally {
      await store.close?.();
    }
  }
}
