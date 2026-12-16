import {
  DECISION_POLICY,
  decisionPassageStart,
  decisionPassages,
  extractDecisionPassage,
  isStructuralNumber,
} from "../server/decisions/extraction.ts";
import { decideInBatches, decisionConnection, type Question } from "../server/decisions/client.ts";
import { coverageCandidates } from "../server/decisions/coverage.ts";
import { joinAdjacentCoverage, type DecisionFallbackScope } from "../server/decisions/fallback.ts";
import { listFacts } from "../src/lib/ontology/factReview.ts";
import { parseTBox } from "../src/lib/ontology/tboxParser.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser } from "playwright";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { driveRun, startApp } from "./helpers.ts";
import type { DecisionBank, DecisionConnection } from "../src/types/decision.ts";
import type { CorpusPlan } from "../src/types/corpus.ts";
import type { Project, RevisionWithContent, RunView } from "../src/types/project.ts";

const ns = "http://example.org/pilot#";
const ttl = `
@prefix ex: <${ns}>.
@prefix owl: <http://www.w3.org/2002/07/owl#>.
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
ex:Sample a owl:Class.
ex:Quenching a owl:Class.
ex:underwent a owl:ObjectProperty; rdfs:domain ex:Sample; rdfs:range ex:Quenching.
ex:temperatureC a owl:DatatypeProperty; rdfs:domain ex:Quenching; rdfs:range xsd:decimal.
ex:identifier a owl:DatatypeProperty; rdfs:domain ex:Sample; rdfs:range xsd:string.
`;
const easy = "Sample S1 was heated to 850 °C before quenching at 600 °C.";
const hard = "No. | Part | Description\n6 | Sample S2 | has identifier amber.";
const anotherGap = "Sample S3 has identifier violet.";
const coverageGap = 'Sample S4 has identifier "jade".';
const unrelated = "Keep labels visible and follow the instructions in the printed manual.";
const hardDocument = hard + "\n\n" + "Background material. ".repeat(48) + "\n\n" + anotherGap;
const templates: DecisionBank["templates"] = [
  { kind: "type", uri: ns + "Sample", question: "Is {mention} an identified sample?", criterion: "An explicitly identified sample." },
  { kind: "type", uri: ns + "Quenching", question: "Is {mention} a performed quenching event?", criterion: "A performed quenching event." },
  {
    kind: "relationship",
    uri: ns + "underwent",
    question: "Did {subject} undergo {object}?",
    criterion: "The sample underwent the stated treatment.",
  },
  {
    kind: "attribute",
    uri: ns + "temperatureC",
    question: "Which Celsius value is assigned to {subject}?",
    criterion: "The Celsius value of this event.",
  },
  {
    kind: "attribute",
    uri: ns + "identifier",
    question: "Which identifier is assigned to {subject}?",
    criterion: "The identifier of this sample.",
  },
  {
    kind: "coverage",
    uri: "",
    question: "Is there a supported fact with a missing candidate?",
    criterion: "There is a missing mention or value in a supported fact.",
  },
];

it("assigns identical overlap to the earlier chunk and preserves a statement that straddles the boundary", () => {
  const overlap = "The sample uses a pump.\n\n";
  const prefix = "A guide.\n\n";
  const previous = { start: 0, text: prefix + overlap };
  const same = { start: prefix.length, text: overlap + "Close the cover." };
  expect(decisionPassages(same.text, decisionPassageStart(previous, same))).toEqual([{ start: overlap.length, end: same.text.length }]);
  const interrupted = { ...previous, text: previous.text + "Set the flow to " };
  const continued = { start: same.start, text: overlap + "Set the flow to 3 litres per minute." };
  expect(decisionPassageStart(interrupted, continued)).toBe(overlap.length);
  expect(
    decisionPassageStart(
      { ...previous, text: previous.text + "Set the flow to 3." },
      { start: same.start, text: overlap + "Set the flow to 3.5 litres per minute." },
    ),
  ).toBe(overlap.length);
  expect(decisionPassageStart(previous, { ...same, text: same.text.replace("pump", "valve") })).toBe(0);
  expect(decisionPassageStart(undefined, same)).toBe(0);
});

it("joins adjacent coverage gaps while retaining the limits of separate or targeted passages", () => {
  const chunk = { id: "c1", documentId: "d1", projectId: "p1", ordinal: 0, start: 0, end: 15, text: "One. Two. Both." };
  const first: DecisionFallbackScope = {
    id: "first",
    chunk,
    bounds: { start: 0, end: 5 },
    gaps: [{ kind: "coverage", reason: "possible missing candidate" }],
  };
  const second: DecisionFallbackScope = {
    ...first,
    id: "second",
    bounds: { start: 5, end: 10 },
    gaps: [...first.gaps, { kind: "type", reason: "uncertain", mention: "Two", classes: [ns + "Sample"] }],
  };
  const targeted: DecisionFallbackScope = { ...second, id: "third", bounds: { start: 10, end: 15 }, gaps: second.gaps.slice(1) };
  expect(joinAdjacentCoverage([first, second, targeted])).toEqual([
    { ...first, bounds: { start: 0, end: 10 }, gaps: second.gaps },
    targeted,
  ]);
  expect(joinAdjacentCoverage([first, { ...second, bounds: { start: 6, end: 10 } }])).toHaveLength(2);
  expect(joinAdjacentCoverage([first, { ...second, chunk: { ...chunk, id: "c2" } }])).toHaveLength(2);
  expect(first.bounds.end).toBe(5);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("filters enumerators while preserving numeric data in a table", () => {
  const table = "No. | Part | Description\n6 | Port | rated for 6 V\n7 | Bridge | rated for 3 Mbps";
  expect(isStructuralNumber(table, table.indexOf("6 |"), table.indexOf("6 |") + 1)).toBe(true);
  expect(isStructuralNumber(table, table.indexOf("6 V"), table.indexOf("6 V") + 1)).toBe(false);
  expect(isStructuralNumber("Temperature | Part | Comment\n6 | Port | cooled\n7 | Bridge | warmed", 29, 30)).toBe(false);
  expect(isStructuralNumber("2. Fit the connector", 0, 1)).toBe(true);
  expect(isStructuralNumber("6.2 V at the outlet", 0, 3)).toBe(false);
});

it("does not ask for the reverse of a directed link already supported by the same excerpt", () => {
  const source = "Sample S1 passes workpieces to Sample S2.";
  const propUri = ns + "feedsInto";
  const tbox = parseTBox(
    ttl +
      `
    ex:feedsInto a owl:ObjectProperty; rdfs:label "feeds into"; rdfs:domain ex:Sample; rdfs:range ex:Sample;
      rdfs:comment "The first sample passes workpieces to the second sample." .
  `,
  );
  const chunk = { id: "c", documentId: "d", projectId: "p", ordinal: 0, start: 0, end: source.length, text: source };
  const S1 = { id: "s1", label: "Sample S1", classUri: ns + "Sample" };
  const S2 = { id: "s2", label: "Sample S2", classUri: ns + "Sample" };
  expect(coverageCandidates(tbox, [chunk], { individuals: [S1, S2] }).some(({ gap }) => gap.property === propUri)).toBe(true);
  const known = {
    ...S1,
    objectProperties: [
      {
        propUri,
        targetId: S2.id,
        evidence: [{ quote: source, status: "verified" as const, documentId: "d", start: 0, end: source.length }],
      },
    ],
  };
  expect(coverageCandidates(tbox, [chunk], { individuals: [known, S2] }).some(({ gap }) => gap.property === propUri)).toBe(false);
});

it("splits capacity-rejected decision requests and retains the answers that fit", async () => {
  const calls: string[][] = [];
  const server = createServer(async (req, res) => {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk as Buffer);
    const { questions } = JSON.parse(Buffer.concat(data).toString()) as { questions: Record<string, Question> };
    const ids = Object.keys(questions);
    calls.push(ids);
    res.setHeader("content-type", "application/json");
    if (ids.length > 1 || ids[0] === "blocked") {
      res.writeHead(500).end(JSON.stringify({ error: "Context size has been exceeded." }));
      return;
    }
    res.end(
      JSON.stringify({
        model: "test-nimble",
        answers: Object.fromEntries(ids.map((id) => [id, { type: "noul", noul: 0.95 }])),
        usage: { input_tokens: 21, output_tokens: 2 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("DECISION_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("DECISION_MODEL", "test-nimble");
  try {
    const connection = await decisionConnection(true);
    expect(connection.available).toBe(true);
    const q: Question = { type: "noul", instructions: "Is there a claim?", criteria: { false: "No", true: "Yes" } };
    const result = await decideInBatches(
      {
        bank: { id: "", ontologyHash: "", provider: "codex-cli", model: "default" },
        model: connection.model,
        connectionId: connection.connectionId!,
        policy: DECISION_POLICY,
        fallbackLimit: 20,
      },
      "A sample is present.",
      { retained: q, blocked: q },
      AbortSignal.timeout(3000),
    );
    expect(calls.slice(1)).toEqual([["retained", "blocked"], ["retained"], ["blocked"]]);
    expect(result.answers).toEqual({ retained: { type: "noul", noul: 0.95 } });
    expect(result.trace[1]).toMatchObject({ inputTokens: 21, outputTokens: 2 });
    expect(result.trace[2].error).toMatch(/input capacity/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("keeps numbered descriptions open for review and assigns repeated labels to their own row", async () => {
  const text = "No. | Part | Description\n6 | Sample S9 | A brass prototype.";
  vi.stubEnv("DECISION_BASE_URL", "http://127.0.0.1:48909");
  vi.stubEnv("DECISION_MODEL", "test-table");
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as { questions: Record<string, Question> };
    const ids = Object.keys(request.questions);
    asked.push(...ids);
    return Response.json({
      model: "test-table",
      answers: Object.fromEntries(ids.map((id) => [id, { type: "noul", noul: id === "coverage" ? 0.01 : 0.99 }])),
    });
  });
  const connection = await decisionConnection(true);
  const bank = { id: "", ontologyHash: "", provider: "codex-cli", model: "default", templates };
  const input: Parameters<typeof extractDecisionPassage>[0] = {
    config: { bank, model: connection.model, connectionId: connection.connectionId!, policy: DECISION_POLICY, fallbackLimit: 20 },
    bank,
    tbox: parseTBox(ttl),
    chunk: { id: "c", documentId: "d", projectId: "p", start: 0, end: text.length, ordinal: 0, text },
    bounds: { start: 0, end: text.length },
    known: { individuals: [] },
  };
  const result = await extractDecisionPassage(input);
  expect(result.abox.individuals).toEqual([expect.objectContaining({ label: "S9", classUri: ns + "Sample" })]);
  expect(result.gaps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "attribute", property: ns + "identifier", reason: "unassessed literal in a table description" }),
      { kind: "coverage", reason: "table description could contain other unassessed facts" },
    ]),
  );
  expect(asked.some((id) => id.startsWith("fact_"))).toBe(false);

  const repeated = "No. | Stage | Description\n1 | Quenching | First quenching.\n2 | Quenching | Second quenching.";
  const rows = await extractDecisionPassage({
    ...input,
    chunk: { ...input.chunk, text: repeated, end: repeated.length },
    bounds: { start: 0, end: repeated.length },
  });
  expect(rows.abox.individuals).toEqual([
    expect.objectContaining({ label: "Quenching", classUri: ns + "Quenching" }),
    expect.objectContaining({ label: "Quenching", classUri: ns + "Quenching" }),
  ]);
  expect(new Set(rows.abox.individuals.map(({ id }) => id)).size).toBe(2);
});

it("approves a generated bank, runs the decision model first, resumes a targeted CLI fallback, and uses the standard extractor when disconnected", async () => {
  const temp = await mkdtemp(join(tmpdir(), "ontolab-decision-test-"));
  const testBrowser = process.env.DECISION_BROWSER_TEST === "1";
  let browser: Browser | undefined;
  const app = await startApp(testBrowser ? { distDir: join(process.cwd(), "dist") } : {});
  const c = app.as("pilot");
  let online = true;
  const calls: string[] = [];
  const easyTypes: string[] = [];
  const server = createServer(async (req, res) => {
    if (!online || req.url !== "/v1/systemone" || req.headers.authorization !== "Bearer decision-fixture") {
      res.writeHead(503).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const request = JSON.parse(Buffer.concat(chunks).toString()) as {
      model: string;
      state: string;
      questions: Record<string, { type: string; instructions: string; criteria: Record<string, string> }>;
    };
    calls.push(request.state);
    if (request.state === easy)
      easyTypes.push(
        ...Object.entries(request.questions)
          .filter(([id]) => id.startsWith("type_"))
          .map(([, question]) => question.type),
      );
    const answers = Object.fromEntries(
      Object.entries(request.questions).map(([id, question]) => {
        if (question.type === "noul") {
          let noul = 0.99;
          if (id === "coverage") noul = request.state === unrelated ? 0.45 : 0.01;
          if (id.startsWith("type_") && request.state.startsWith(hard)) noul = 0.45;
          return [id, { type: "noul", noul }];
        }
        const option =
          Object.keys(question.criteria).find((key) =>
            question.criteria[key].includes(
              id.startsWith("type")
                ? question.instructions.includes("quenching")
                  ? "performed quenching event"
                  : "identified sample"
                : question.instructions.includes("Celsius")
                  ? "600 °C"
                  : "No explicit claim",
            ),
          ) ?? "absent";
        return [
          id,
          {
            type: "choice",
            choice: option,
            probabilities: Object.fromEntries(
              Object.keys(question.criteria).map((key) => [
                key,
                key === option ? 0.99 : 0.01 / (Object.keys(question.criteria).length - 1),
              ]),
            ),
          },
        ];
      }),
    );
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: request.model, answers, usage: { input_tokens: 100 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const binary = join(temp, "fixture-cli");
  const log = join(temp, "calls.jsonl");
  const fixture = `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.includes("--help")) { console.log("--json-schema --restricted --tools --strict-mcp-config --setting-sources"); process.exit(); }
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (part) => { prompt += part; });
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({prompt, hasDecisionKey: !!process.env.DECISION_API_KEY}) + "\\n");
  const retry = prompt.includes("Only the listed scope IDs must be returned in this retry");
  const output = prompt.includes("Draft the reusable")
    ? {templates: JSON.parse(fs.readFileSync(${JSON.stringify(join(temp, "templates.json"))}, "utf8"))}
    : {scopes: [...prompt.matchAll(/"scopeId":"((?:decision|coverage):[^"]+)"/g)].slice(0,1).map((hit) => {
        const coverage = hit[1].startsWith("coverage:");
        const [label, value, quote] = coverage
          ? ["S4","jade",${JSON.stringify(coverageGap)}]
          : !retry
          ? ["S2","amber",${JSON.stringify(hard)}]
          : ["S3","violet",${JSON.stringify(anotherGap)}];
        return {scopeId:hit[1], individuals:[
          {id:"new-"+label, classUri:${JSON.stringify(ns + "Sample")}, label, sourceEvidence:quote, dataProperties:[
            {propUri:${JSON.stringify(ns + "identifier")}, value, datatype:"string", quote},
            ...(!retry && !coverage ? [{propUri:${JSON.stringify(ns + "identifier")}, value:"6", datatype:"string", quote}] : []),
          ], objectProperties:[]},
          ...(!retry && !coverage ? [] : [{id:"unrequested", classUri:${JSON.stringify(ns + "Sample")}, label:"Unrequested", sourceEvidence:quote, dataProperties:[{propUri:${JSON.stringify(ns + "identifier")}, value, datatype:"string", quote}], objectProperties:[]}]),
        ], proposedTerms:[]};
      })};
  console.log(JSON.stringify({type:"result", subtype:"success", structured_output:output, usage:{input_tokens:100, output_tokens:10, cache_read_input_tokens:10}}));
});
`;
  await writeFile(binary, fixture);
  await chmod(binary, 0o700);
  vi.stubEnv("LOCAL_CLI_ENABLED", "1");
  vi.stubEnv("ONTOLAB_CLAUDE_BIN", binary);
  vi.stubEnv("DECISION_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("DECISION_MODEL", "nimble");
  vi.stubEnv("DECISION_API_KEY", "decision-fixture");
  const logged = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row) as { prompt: string; hasDecisionKey: boolean });
  try {
    const parent = (
      await c.json<{ project: Project }>("POST", "/api/projects", {
        name: "Pilot",
        settings: { provider: "mock", model: "mock-1", models: { embeddings: "hash", nli: "off" } },
      })
    ).body.project;
    const draft = (
      await c.json<{ revision: RevisionWithContent }>("POST", `/api/projects/${parent.id}/revisions`, {
        source: "import",
        content: { modules: [{ id: "ontology", name: "pilot.ttl", turtle: ttl }], baseIri: ns },
      })
    ).body.revision;
    expect((await c.json("POST", `/api/projects/${parent.id}/revisions/${draft.id}/commit`, { acknowledgedWarnings: true })).status).toBe(
      200,
    );
    const corpus = (
      await c.json<{ corpus: Project }>("POST", `/api/projects/${parent.id}/corpora`, {
        name: "Pilot graph",
        ontologyRevisionId: draft.id,
        provider: "mock",
        model: "mock-1",
      })
    ).body.corpus;
    const root = `/api/projects/${corpus.id}`;
    const path = `${root}/corpus`;
    const approved = await c.json<{ connection: DecisionConnection; bank?: DecisionBank }>("GET", `${path}/decision`);
    expect(approved.body.connection).toMatchObject({ available: true, model: "nimble", apiKeyConfigured: true });
    expect(approved.body.bank).toBeUndefined();
    const generate = () =>
      c.json<{ bank: DecisionBank }>("POST", `${path}/decision/questions`, {
        provider: "claude-cli",
        model: "sonnet",
        ontologyRevisionId: draft.id,
      });
    await writeFile(
      join(temp, "templates.json"),
      JSON.stringify(templates.map((t, i) => (i ? t : { ...t, question: "Is {bad_slot} a sample?" }))),
    );
    expect((await generate()).status).toBe(422);
    await writeFile(join(temp, "templates.json"), JSON.stringify(templates));
    if (testBrowser) {
      const { chromium } = await import("playwright");
      browser = await chromium.launch();
      const page = await browser.newPage({ extraHTTPHeaders: { "x-test-user": "pilot" } });
      page.setDefaultTimeout(6000);
      await page.goto(`${app.url}/p/${corpus.id}/graph?tab=settings`);
      await page
        .getByRole("heading", { name: "Extraction pipeline" })
        .waitFor()
        .catch(async (error: unknown) => {
          throw new Error(`Graph settings unavailable at ${page.url()}: ${(await page.locator("body").innerText()).slice(0, 900)}`, {
            cause: error,
          });
        });
      await page.getByText("Decision model connected · nimble", { exact: true }).waitFor();
      await page.getByLabel("Pipeline for the next update").selectOption("decision");
      await page.getByLabel("CLI for question generation and fallback").selectOption("claude-cli");
      await page.getByLabel("CLI model", { exact: true }).selectOption("sonnet");
      await page.getByRole("button", { name: "Generate question bank" }).click();
      await page.getByText("6 questions · claude-cli / sonnet", { exact: true }).waitFor();
      const saved = page.waitForResponse(
        (response) => response.request().method() === "PUT" && response.url().endsWith(path + "/settings"),
      );
      await page.getByRole("button", { name: "Save graph settings" }).click();
      const savedResponse = await saved;
      expect(savedResponse.status(), await savedResponse.text()).toBe(200);
      await page.reload();
      await page.getByText("6 questions · claude-cli / sonnet", { exact: true }).waitFor();
    } else {
      const generated = await generate();
      expect(generated.status, JSON.stringify(generated.body)).toBe(200);
      expect(generated.body.bank.templates).toHaveLength(6);
      expect((await c.json("PUT", `${path}/settings`, { decisionBankId: generated.body.bank.id })).status).toBe(200);
    }
    const bank = (await c.json<{ bank: DecisionBank }>("GET", `${path}/decision`)).body.bank;
    expect(bank.templates).toHaveLength(6);
    expect(bank.generationUsage).toEqual({ inputTokens: 110, outputTokens: 10, cachedInputTokens: 10 });
    expect(await logged()).toHaveLength(2);
    expect(
      (
        await app.as("other").json("POST", `${path}/decision/questions`, {
          provider: "claude-cli",
          model: "sonnet",
          ontologyRevisionId: draft.id,
        })
      ).status,
    ).toBe(404);

    expect((await c.upload(`${path}/documents`, "easy.txt", easy, false)).status).toBe(201);
    expect((await c.upload(`${path}/documents`, "hard.txt", hardDocument, false)).status).toBe(201);
    expect((await c.upload(`${path}/documents`, "unrelated.txt", unrelated, false)).status).toBe(201);
    expect((await c.upload(`${path}/documents`, "coverage.txt", coverageGap, false)).status).toBe(201);
    await app.processDocuments();
    const plan = (await c.json<CorpusPlan>("POST", `${path}/plan`, {})).body;
    expect(plan.errors).toEqual([]);
    expect(plan.decision?.bank.id).toBe(bank.id);
    const started = await c.json<{ run: RunView }>("POST", `${path}/updates`, { hash: plan.hash });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const run = started.body.run;
    const batches = run.steps.filter((step) => step.kind === "decision_fallback");
    expect(batches).toHaveLength(4);
    expect(batches.map((step) => step.decisionKeys?.length)).toEqual([1, 2, 1, 1]);
    expect(run.steps.filter((step) => step.kind === "decision_coverage")).toHaveLength(4);
    const runPath = `${root}/runs/${run.id}`;
    await c.json("POST", `${runPath}/advance`);
    await c.json("POST", `${runPath}/advance`);
    expect(await logged()).toHaveLength(2);
    const paused = await c.json<{ run: RunView }>("POST", `${runPath}/pause`);
    expect(paused.body.run.status).toBe("paused");
    await c.json("POST", `${runPath}/retry`);
    const done = await driveRun(c, corpus.id, run.id);
    expect(done.status, JSON.stringify(done)).toBe("ready_for_review");
    const invocations = await logged();
    expect(invocations).toHaveLength(5);
    expect(invocations.every((entry) => !entry.hasDecisionKey)).toBe(true);
    const encodedHard = JSON.stringify(hard).slice(1, -1);
    expect(invocations[2].prompt).toContain(encodedHard);
    expect(invocations[2].prompt).toContain(anotherGap);
    expect(invocations[2].prompt).toContain("unresolved type blocked property checks");
    expect(invocations[3].prompt).toContain(anotherGap);
    expect(invocations[3].prompt).not.toContain(encodedHard);
    expect(invocations[3].prompt).toContain('"kind":"attribute"');
    expect(invocations[3].prompt).not.toContain(easy);
    expect(invocations[4].prompt).toContain(JSON.stringify(coverageGap).slice(1, -1));
    expect(invocations[4].prompt).toContain('"kind":"attribute"');
    expect(invocations[4].prompt).not.toContain('"kind":"coverage"');
    expect(invocations[4].prompt).not.toContain(anotherGap);
    expect(calls.filter((state) => state === easy)).toHaveLength(2);
    expect(easyTypes).toEqual(["noul", "noul"]);
    expect(calls.filter((state) => state === unrelated)).toHaveLength(1);
    expect(invocations.at(-1)!.prompt).not.toContain(unrelated);
    expect(done.usage).toEqual({ inputTokens: 330, outputTokens: 30, cachedInputTokens: 30 });
    const result = await c.json<{ revision: RevisionWithContent }>("GET", `${root}/revisions/${done.resultRevisionId}`);
    const facts = result.body.revision.content.abox!.individuals;
    expect(facts.find((ind) => ind.classUri === ns + "Quenching")?.dataProperties).toEqual([
      expect.objectContaining({
        value: "600",
        review: expect.objectContaining({ status: "candidate" }),
        evidence: [expect.objectContaining({ quote: easy, status: "verified" })],
      }),
    ]);
    const sample = facts.find((ind) => ind.label === "S1");
    expect(sample?.objectProperties).toEqual([
      expect.objectContaining({ propUri: ns + "underwent", targetId: facts.find((ind) => ind.classUri === ns + "Quenching")!.id }),
    ]);
    expect(facts.find((ind) => ind.label === "S2")?.dataProperties?.map((property) => property.value)).toEqual(["amber"]);
    expect(facts.find((ind) => ind.label === "S3")?.dataProperties?.[0]).toMatchObject({ value: "violet" });
    expect(facts.find((ind) => ind.label === "S4")?.dataProperties?.[0]).toMatchObject({
      value: "jade",
      evidence: [expect.objectContaining({ quote: coverageGap, status: "verified" })],
    });
    expect(facts.some((ind) => ind.label === "Unrequested")).toBe(false);

    const decisions = listFacts(result.body.revision.content.abox!).map(({ key }) => ({ key, status: "accepted" }));
    const resultPath = `${root}/revisions/${done.resultRevisionId}`;
    expect((await c.json("POST", `${resultPath}/facts/review`, { decisions })).status).toBe(200);
    expect((await c.json("POST", `${resultPath}/commit`, { acknowledgedWarnings: true })).status).toBe(200);
    online = false;
    expect((await c.upload(`${path}/documents`, "new.txt", "Sample S3 is available.", false)).status).toBe(201);
    await app.processDocuments();
    const disconnected = await c.json<{ connection: DecisionConnection }>("GET", `${path}/decision?refresh=1`);
    expect(disconnected.body.connection.available).toBe(false);
    const standard = (await c.json<CorpusPlan>("POST", `${path}/plan`, {})).body;
    expect(standard.decision).toBeUndefined();
    expect(standard.errors).toEqual([]);
    expect(standard.warnings.join(" ")).toContain("standard extractor");
    expect(standard.hash).not.toBe(plan.hash);
    expect(standard.reused).toBe(4);
    expect(standard.processDocumentIds).toHaveLength(1);
    const standardRun = await c.json<{ run: RunView }>("POST", `${path}/updates`, { hash: standard.hash });
    expect(standardRun.status, JSON.stringify(standardRun.body)).toBe(200);
    expect(standardRun.body.run.steps.some((step) => step.kind === "chunk")).toBe(true);
    expect(standardRun.body.run.provider).toBe("mock");
    expect((await driveRun(c, corpus.id, standardRun.body.run.id)).status).toBe("ready_for_review");
    expect(await logged()).toHaveLength(5);
  } finally {
    await browser?.close();
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(temp, { recursive: true, force: true });
  }
});
