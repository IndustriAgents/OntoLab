import { afterEach, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { driveRun, startApp } from "./helpers.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import type { Project, RevisionWithContent, RunView } from "../shared/contracts/project.ts";
import type { CorpusPlan } from "../shared/contracts/corpus.ts";
import { autoREPlan, extractAutoRE, parseAutoREFact } from "../server/modules/extraction/autore.ts";
import { createLocalStore } from "../server/store/local.ts";
import * as tokenization from "../server/ml/tokenization.ts";
import * as embeddings from "../server/ml/embeddings.ts";
import * as nli from "../server/ml/nli.ts";
import * as decisions from "../server/decisions/client.ts";
import * as structured from "../server/integrations/llm/structured.ts";
import { extractABox } from "../server/modules/extraction/extract.ts";

const ttl = `
@prefix : <http://example.org/#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:Person a owl:Class . :City a owl:Class .
:P19 a owl:ObjectProperty ; rdfs:domain :Person ; rdfs:range :City .
:dateOfBirth a owl:DatatypeProperty ; rdfs:domain :Person ; rdfs:range <http://www.w3.org/2001/XMLSchema#string> .
`;
const tbox = parseTBox(ttl);
const text = "Albert Einstein was born on 14 March 1879 in Ulm.";
const docs = [{ name: "bio.txt", text }];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("uses one structured call for direct extraction, including a long empty passage", async () => {
  const send = vi
    .spyOn(structured, "callStructured")
    .mockResolvedValue({ data: { individuals: [], relations: [] }, usage: { input_tokens: 40, output_tokens: 5 } });
  const out = await extractABox(
    { tbox, documents: [{ name: "test", text: "irrelevant ".repeat(200) }] },
    { provider: "mock", model: "mock-1" },
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(out.abox.individuals).toEqual([]);
  expect(out.usage.input_tokens).toBe(40);
  expect(JSON.stringify(send.mock.calls[0][0].schema)).toContain("dateOfBirth");
});

it("rejects malformed or executable AutoRE fact lines", () => {
  expect(parseAutoREFact('["a", "b", "c"]')).toEqual(["a", "b", "c"]);
  expect(parseAutoREFact("['a','b','c']; f()")).toBeUndefined();
  expect(parseAutoREFact("['a', f(), 'c']")).toBeUndefined();
  expect(parseAutoREFact("['a', 'b', 'c', 'd']")).toBeUndefined();
});

async function fixture() {
  const app = await startApp();
  const dir = join(app.dataDir, "data", "relations_desc");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "relation_pid_name.json"), JSON.stringify({ P19: "place of birth" }));
  await writeFile(
    join(dir, "relation_description_redocred.json"),
    JSON.stringify({ "date of birth": "Birth date", "place of birth": "Birthplace" }),
  );
  const calls: number[] = [];
  const settings = { truncated: false, wrongAdapter: false };
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/lora-adapters") {
      res.end(
        JSON.stringify(["relation", "subject", settings.wrongAdapter ? "wrong" : "fact"].map((name, id) => ({ path: name + ".gguf", id }))),
      );
      return;
    }
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    if (req.url === "/v1/systemone") {
      res.end(
        JSON.stringify({
          model: "test",
          answers: Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: "noul", noul: 0.91 }])),
        }),
      );
      return;
    }
    const stage = body.lora[0].id;
    calls.push(stage);
    const content =
      stage === 0
        ? "place of birth\ndate of birth\nunsupported"
        : stage === 1
          ? "Albert Einstein"
          : body.prompt.includes("Birthplace")
            ? "['Albert Einstein','place of birth','Ulm']\n['Albert Einstein','place of birth','Paris']"
            : "['Albert Einstein','date of birth','14 March 1879']";
    res.end(JSON.stringify({ content, tokens_evaluated: 25, tokens_predicted: 5, truncated: settings.truncated && stage === 1 }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  vi.stubEnv("ONTOLAB_AUTORE_URL", url);
  vi.stubEnv("ONTOLAB_AUTORE_DIR", app.dataDir);
  vi.stubEnv("DECISION_BASE_URL", url);
  vi.stubEnv("DECISION_MODEL", "test");
  return {
    app,
    c: app.as("alice"),
    calls,
    settings,
    close: async () => {
      server.close();
      await app.close();
    },
  };
}

it("runs all three engines on the same graph with separate plans, caches and token accounting", async () => {
  const { c, app, calls, close } = await fixture();
  try {
    const project = (
      await c.json<{ project: Project }>("POST", "/api/projects", { name: "Bio", settings: { provider: "mock", model: "mock-1" } })
    ).body.project;
    const path = "/api/projects/" + project.id;
    const rev = (
      await c.json<{ revision: RevisionWithContent }>("POST", path + "/revisions", {
        source: "import",
        content: { modules: [{ name: "bio.ttl", id: "bio", turtle: ttl }], baseIri: "http://example.org/#" },
      })
    ).body.revision;
    expect((await c.json("POST", path + "/revisions/" + rev.id + "/commit", { acknowledgedWarnings: true })).status).toBe(200);
    const graph = (await c.json<{ corpus: Project }>("POST", path + "/corpora", { name: "Bios", ontologyRevisionId: rev.id })).body.corpus;
    const cp = "/api/projects/" + graph.id + "/corpus";
    const counter = vi.spyOn(tokenization, "embeddingCounter");
    const store = createLocalStore(app.dataDir).forUser({ id: "alice" });
    // Simulate settings from a pre-migration graph. The original model is no longer installed.
    const oldSettings = structuredClone(graph.settings);
    delete oldSettings.corpus!.engine;
    oldSettings.corpus!.decisionEnabled = true;
    oldSettings.corpus!.chunking!.tokens!.embedding.profile = "retired-model";
    await store.projects.update(graph.id, { settings: oldSettings });
    const embed = vi.spyOn(embeddings, "getEmbedder");
    const verify = vi.spyOn(nli, "getNliScorer");
    const lexical = vi.spyOn(nli, "lexicalEntailment");
    const decide = vi.spyOn(decisions, "decisionConnection");
    const direct = vi.spyOn(structured, "callStructured");
    await c.upload(cp + "/documents", "bio.txt", text, false);
    await app.processDocuments();
    const plan = async () => (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const first = await plan();
    expect(first).toMatchObject({ engine: "direct", calls: 1, errors: [] });
    const start = async (hash: string) => (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash })).body.run;
    const run = await start(first.hash);
    expect((await driveRun(c, graph.id, run.id)).status).toBe("ready_for_review");
    expect(direct).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    expect((await c.json("PUT", cp + "/settings", { engine: "autore" })).status).toBe(200);
    const second = await plan();
    expect(second).toMatchObject({ engine: "autore", calls: 5, errors: [] });
    expect((await c.json("POST", cp + "/updates", { hash: first.hash })).status).toBe(409);
    const auto = await start(second.hash);
    const done = await driveRun(c, graph.id, auto.id);
    expect(done).toMatchObject({ status: "ready_for_review", provider: "autore", usage: { inputTokens: 125, outputTokens: 25 } });
    expect(calls).toEqual([0, 1, 2, 1, 2]);
    const draft = (
      await c.json<{ revision: RevisionWithContent }>("GET", "/api/projects/" + graph.id + "/revisions/" + done.resultRevisionId)
    ).body.revision;
    const nodes = draft.content.abox!.individuals;
    const person = nodes.find((i) => i.label === "Albert Einstein")!;
    expect(nodes).toHaveLength(2);
    expect(person.dataProperties?.[0].value).toBe("14 March 1879");
    expect(person.objectProperties?.[0].targetId).toBe(nodes.find((i) => i.label === "Ulm")!.id);
    expect(person.review?.status).toBe("candidate");
    expect(direct).toHaveBeenCalledTimes(1);
    expect((await c.json("PUT", cp + "/settings", { engine: "rhf" })).status).toBe(200);
    const third = await plan();
    expect(third).toMatchObject({ engine: "rhf", calls: 3, errors: [] });
    const usage = { input_tokens: 70, output_tokens: 12 };
    const classKey = "C" + tbox.classes.findIndex((cls) => cls.uri.endsWith("Person"));
    direct
      .mockResolvedValueOnce({ data: { rows: ["P0"] }, usage })
      .mockResolvedValueOnce({
        data: { rows: [{ properties: ["P0"], subject: "Albert Einstein", alternate: "Einstein", classKey }] },
        usage,
      })
      .mockResolvedValueOnce({
        data: {
          rows: [{ head: "H0", value: "Ulm", quote: text, objectType: "C" + tbox.classes.findIndex((cls) => cls.uri.endsWith("City")) }],
        },
        usage,
      });
    const staged = await start(third.hash);
    const stagedDone = await driveRun(c, graph.id, staged.id);
    expect(stagedDone).toMatchObject({ status: "ready_for_review", usage: { inputTokens: 210, outputTokens: 36 } });
    expect(direct).toHaveBeenCalledTimes(4);
    expect(calls).toEqual([0, 1, 2, 1, 2]);
    for (const spy of [counter, embed, verify, lexical, decide]) expect(spy).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it("rejects unsupported properties, wrong adapters and truncation without calling a direct provider", async () => {
  const { settings, close } = await fixture();
  try {
    const send = vi.spyOn(structured, "callStructured");
    await expect(autoREPlan(parseTBox(ttl.replace("dateOfBirth", "localIdentifier")))).rejects.toThrow(/localIdentifier/);
    settings.wrongAdapter = true;
    await expect(extractAutoRE(tbox, docs)).rejects.toThrow(/adapters/);
    settings.wrongAdapter = false;
    settings.truncated = true;
    await expect(extractAutoRE(tbox, docs)).rejects.toMatchObject({ usage: { input_tokens: 50, output_tokens: 10 } });
    expect(send).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it("serves decision, embedding and lexical requests independently of any project", async () => {
  const { c, calls, close } = await fixture();
  try {
    const post = (route: string, b: object) => c.json("POST", "/api/services/" + route, b);
    expect(await post("decision", { state: text, question: "Is a date mentioned?" })).toMatchObject({
      status: 200,
      body: { answers: { answer: { noul: 0.91 } } },
    });
    expect(await post("lexical", { premise: text, hypothesis: text })).toMatchObject({ status: 200, body: { score: 1 } });
    expect(await post("embeddings", { texts: [text] })).toMatchObject({ status: 200, body: { vectors: [expect.any(Array)] } });
    expect((await post("embeddings", { texts: [] })).status).toBe(400);
    expect(calls).toEqual([]);
  } finally {
    await close();
  }
});
