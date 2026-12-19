import { cases } from "./pizza-menus";
// Explicit, quota-consuming smoke test. Never touches the user's data directory.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import type { Project, RevisionWithContent } from "../shared/contracts/project";
import { listFacts } from "../shared/ontology/factReview.ts";
import { parseABoxTurtle } from "../shared/ontology/aboxFromTurtle.ts";
import { assessChanges } from "../shared/domain/knowledge/assessment.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
process.env.MOCK_LLM = "0";
process.env.STORE_MODE = "local";
const model = process.env.PIZZA_MODEL ?? "gpt-5.6-luna";
assert(/^gpt-[\d.]+-(luna|terra)$/.test(model));
const settings = { provider: "codex-cli", model };
const { cliUsage } = await import("../server/cli/invoke.ts");
let total = 0,
  cached = 0,
  output = 0,
  calls = 0;
cliUsage.subscribe((raw) => {
  const event = raw as { input_tokens: number; cache_read_input_tokens?: number; output_tokens: number };
  console.log("CLI", JSON.stringify(raw));
  total += event.input_tokens;
  cached += event.cache_read_input_tokens ?? 0;
  output += event.output_tokens;
  calls++;
});
const { stopSparqlPool } = await import("../server/modules/answers/sparqlPool.ts");
const { projectBackend } = await import("../server/graphchat/backend.ts");
const { planLookup, lookupAnswer } = await import("../server/modules/answers/queryPlanning.ts");
const { startApp } = await import("../tests/helpers.ts");
const turtle = readFileSync("tests/fixtures/pizza/published-subset.ttl", "utf8");
const tbox = parseTBox(turtle);
const ns = "http://www.co-ode.org/ontologies/pizza/pizza.owl#";
const [lunch, dinner] = cases.original;
const replacement = dinner.replace(", mozzarella and tomato", " and mozzarella");
const owner = "live-pizza";
const app = await startApp({ distDir: resolve("dist") });
const browser = await chromium.launch();
// The shared test harness usually freezes its clock. Live provider retries
// and lease expiry need wall time.
const clock = setInterval(() => {
  app.clock.now = new Date();
}, 200);
app.clock.now = new Date();
try {
  const c = app.as(owner);
  async function post<T>(path: string, data: unknown) {
    const r = await c.json<T>("POST", path, data);
    if (r.status >= 400) throw Error(path + " " + JSON.stringify(r.body).slice(0, 400));
    return r.body;
  }
  const { project } = await post<{ project: Project }>("/api/projects", { name: "Live menus", settings });
  const parent = "/api/projects/" + project.id;
  const { revision } = await post<{ revision: RevisionWithContent }>(parent + "/revisions", {
    source: "import",
    content: { modules: [{ name: "pizza.ttl", turtle }], abox: null, baseIri: ns },
  });
  await post(parent + "/revisions/" + revision.id + "/commit", { acknowledgedWarnings: true });
  const { corpus } = await post<{ corpus: Project }>(parent + "/corpora", { ...settings, name: "Menus", ontologyRevisionId: revision.id });
  const path = "/api/projects/" + corpus.id;
  const graph = app.url + "/p/" + corpus.id;
  const p = await browser.newPage({ extraHTTPHeaders: { "x-test-user": owner } });
  p.setDefaultTimeout(15000);
  const click = (name: string) => p.getByRole("button", { name, exact: true }).first().click();
  const file = (name: string, text: string) => ({ name, mimeType: "text/markdown", buffer: Buffer.from(text) });
  const docIds = new Map<string, string>();
  async function extract(updated: boolean) {
    await p.goto(graph + "/graph?tab=documents");
    if (updated) {
      await p.getByLabel("Document actions for dinner.md").click();
      await click("Replace document");
    }
    const names = updated ? ["dinner.md"] : ["lunch.md", "dinner.md"];
    const files = updated ? [file("dinner.md", replacement)] : [file("lunch.md", lunch), file("dinner.md", dinner)];
    const input = p.locator(updated ? "input[type=file]:not([multiple])" : "input[type=file][multiple]").first();
    const [responses] = await Promise.all([
      Promise.all(
        names.map((name) =>
          p.waitForResponse(
            (r) =>
              r.request().method() === "POST" && r.url().includes("/corpus/documents") && r.request().headers()["x-file-name"] === name,
          ),
        ),
      ),
      input.setInputFiles(files),
    ]);
    for (const [i, response] of responses.entries()) {
      assert.equal(response.status(), 201);
      docIds.set(names[i], (await response.json()).document.id);
    }
    await app.processDocuments();
    await p.reload();
    await p
      .getByText("codex-cli / " + model, { exact: false })
      .first()
      .waitFor();
    if (
      !updated &&
      model === "gpt-5.6-luna" &&
      process.env.ONTOLAB_CODEX_EXTRACTION_CONTEXT !== "default" &&
      process.env.ONTOLAB_COMPACT_ONTOLOGY !== "0"
    ) {
      await p.goto(graph + "/graph?tab=updates");
      await p.getByText("Selective review", { exact: true }).first().waitFor();
      const advanced = p.getByText("Advanced update options and processing details", { exact: true });
      await advanced.click();
      const choice = p.getByRole("combobox", { name: /Extraction for short documents/ });
      await choice.selectOption("discover");
      await p.getByText("Standard extraction", { exact: true }).first().waitFor();
      await choice.selectOption("fixed");
      await p.getByText("Selective review", { exact: true }).first().waitFor();
      await advanced.click();
    }
    if (updated)
      await p
        .getByText(/1 replacement. 1 unchanged document reused/)
        .first()
        .waitFor();
    await click(updated ? "Update knowledge graph" : "Create knowledge graph");
    const failure = p.getByText("Extraction needs attention", { exact: true });
    for (let attempt = 0; ; attempt++) {
      const ok = await Promise.race([
        p.waitForURL(graph + "/explore?rev=*", { timeout: 300000 }).then(() => true),
        failure.waitFor({ timeout: 300000 }).then(() => false),
      ]);
      if (ok) break;
      const message = (await p.locator("body").innerText()).slice(-800);
      if (attempt || process.env.PIZZA_RETRY_INTERRUPTED !== "1" || !message.includes("did not complete successfully"))
        throw Error(message);
      console.warn("Retrying interrupted step once. Completed calls so far", calls);
      await click("Retry unfinished work");
      await failure.waitFor({ state: "hidden" });
    }
    console.log("Usage", JSON.stringify({ calls, total, cached, uncached: total - cached, output }));
    if (!updated && process.env.PIZZA_EXPECT_PAIRED === "1") assert.equal(calls, 1, "Expected one paired extraction for explicit menus");
    total = cached = output = calls = 0;
    const url = path + "/revisions/" + new URL(p.url()).searchParams.get("rev");
    const read = async () => (await c.json<{ revision: RevisionWithContent }>("GET", url)).body.revision;
    const draft = await read();
    const run = (await c.json<{ run: { model: string; provider: string } }>("GET", path + "/runs/" + draft.runId)).body.run;
    assert.equal(run.model, model);
    assert.equal(run.provider, "codex-cli");
    await p.getByRole("link", { name: "Review changes", exact: true }).click();
    await p.locator(".corpus-claim-list").waitFor();
    for (let n = 0; n < 2 && (await p.getByText("Preview correction", { exact: true }).count()); n++) {
      await click("Preview correction");
      await click("Confirm separate instances");
    }
    await p.waitForFunction(() => !document.body.innerText.includes("Review shared instance"));
    const expected = updated ? 4 : 5;
    const check = (r: RevisionWithContent) => {
      const a = r.content.abox!;
      const facts = listFacts(a);
      assert.equal(facts.length, updated ? 14 : 16);
      assert(facts.every((f) => f.evidence.some((e) => e.status === "verified")));
      const index = assessChanges(a, tbox);
      assert.equal(index.shared.length, 0);
      assert(!r.content.resolution?.candidates.some((m) => m.decision === "merge" && index.mergeConflict(m.ids)));
      for (const [kind, base, toppings] of [
        ["Margherita", "ThinAndCrispyBase", ["MozzarellaTopping", "TomatoTopping"]],
        ["American", "DeepPanBase", ["PeperoniSausageTopping", "MozzarellaTopping", ...(updated ? [] : ["TomatoTopping"])]],
      ] as const) {
        const pizza = a.individuals.find((i) => i.classUri === ns + kind)!;
        assert(
          pizza.evidence?.some((e) => e.status === "verified" && e.quote.includes(kind)),
          "Missing explicit type evidence for " + kind,
        );
        const source = kind === "American" ? (updated ? replacement : dinner) : lunch;
        assert.match(pizza.label || pizza.id, kind === "American" ? /brooklyn/i : /roma/i);
        const documentId = docIds.get(kind === "American" ? "dinner.md" : "lunch.md");
        assert(documentId);
        const links = pizza.objectProperties ?? [];
        for (const fact of [pizza, ...links, ...links.map((link) => index.byId.get(link.targetId)!)])
          assert(
            fact.evidence?.every((e) => e.documentId === documentId) &&
              fact.evidence.some((e) => e.status === "verified" && e.quote && source.includes(e.quote)),
            JSON.stringify({ source, evidence: fact.evidence }),
          );
        const targets = (name: string) =>
          pizza.objectProperties
            ?.filter((o) => o.propUri === ns + name)
            .map((o) => index.byId.get(o.targetId)?.classUri)
            .sort();
        assert.deepEqual(targets("hasBase"), [ns + base]);
        assert.deepEqual(targets("hasTopping"), toppings.map((t) => ns + t).sort());
      }
    };
    await p.locator(".corpus-claim-list button").first().click();
    await click("Inspect evidence");
    await p.locator("mark").first().waitFor();
    await p.keyboard.press("Escape");
    check(await read());
    const rows = p.locator(".corpus-claim-list button");
    if (updated) await click("Confirm all proposed removals");
    for (let n = 0; n < (await rows.count()); n++) {
      if ((await rows.nth(n).innerText()).includes("candidate")) {
        await rows.nth(n).click();
        await click("Accept fact");
      }
    }
    await click(updated ? "Save graph update" : "Save knowledge graph");
    const [committed] = await Promise.all([p.waitForResponse((r) => r.url().endsWith(url + "/commit")), click("Save version")]);
    assert.equal(committed.status(), 200, committed.ok() ? undefined : (await committed.text()).slice(0, 400));
    const saved = await read();
    check(saved);
    assert.equal(saved.status, "committed");
    const result = await post<{ rows: unknown[] }>(url + "/sparql", {
      sparql: "SELECT ?pizza ?item WHERE { ?pizza <" + ns + "hasTopping> ?item }",
    });
    assert.equal(result.rows.length, expected);
    const brooklyn = saved.content.abox!.individuals.find((i) => i.classUri === ns + "American")!;
    const plan = planLookup(
      "How many toppings does " + (brooklyn.label || brooklyn.id) + " have?",
      saved.content.abox!,
      tbox,
      saved.content.baseIri,
    );
    assert(plan);
    const answer = await lookupAnswer(plan, projectBackend(saved, tbox, "accepted-only"), [], "Q1");
    assert.deepEqual(answer?.values, [updated ? "2" : "3"]);
    const exported = await c.get(url + "/export?scope=abox&ack=1&provenance=none");
    assert.equal(exported.status, 200);
    assert.equal(listFacts(parseABoxTurtle(await exported.text())).filter((f) => f.kind === "link").length, expected + 2);
    console.log("PASS", model, "version", saved.number, "verified facts", listFacts(saved.content.abox!).length);
  }
  await extract(false);
  await extract(true);
} finally {
  clearInterval(clock);
  await browser.close();
  await app.close();
  await stopSparqlPool();
}
