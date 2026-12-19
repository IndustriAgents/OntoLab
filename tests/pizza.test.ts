import * as runs from "../server/modules/runs/runs";
import { startWorker } from "../server/worker";
import { createLocalStore } from "../server/store/local";
import { silentLogger } from "../server/services/context";
import { updateOutcome } from "../src/lib/corpusApi";
import { fixture, seedPizza } from "./pizzaFixture";
import { expect, it, vi } from "vitest";
import { driveRun, startApp } from "./helpers";
import type { RevisionWithContent, RunView } from "../shared/contracts/project";
import type { CorpusPlan } from "../shared/contracts/corpus";
import { listFacts } from "../shared/ontology/factReview";

it("keeps the Pizza project result and managed draft separately addressable", async () => {
  const app = await startApp();
  try {
    const { c, graph, path, cp } = await seedPizza(app);
    const { hash } = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const run = (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash })).body.run;
    const result = await driveRun(c, graph.id, run.id);
    const url = path + "/revisions/" + result.resultRevisionId;
    const draft = (await c.json<{ revision: RevisionWithContent }>("GET", url)).body.revision;
    expect(draft.parentId).toBe(graph.currentRevisionId);
    expect(draft.status).toBe("draft");
    const facts = listFacts(draft.content.abox!);
    expect(facts.filter((f) => f.kind === "type")).toHaveLength(7);
    expect(facts.every((f) => f.status === "candidate")).toBe(true);
    expect(facts.flatMap((f) => f.evidence.map((e) => e.quote))).toEqual(
      expect.arrayContaining(["lunch.txt", "dinner.txt"].map((f) => fixture(f).trim())),
    );
    expect((await c.json("POST", cp + "/updates", { hash })).body).toMatchObject({ revision: { id: draft.id } });
    expect((await app.as("bob").json("GET", url)).status).toBe(404);
  } finally {
    await app.close();
  }
});

it("replays graph creation safely and uses the same Pizza plan over actions and HTTP", async () => {
  const app = await startApp();
  try {
    const { c, parent, graph, cp, path } = await seedPizza(app);
    const input = {
      projectId: parent.id,
      name: "Pizza copy",
      ontologyRevisionId: graph.settings.corpus!.requestedOntologyRevisionId,
      provider: "mock",
      model: "mock-1",
      requestId: "pizza_creation_123",
    };
    const create = () => c.json<{ destination: string }>("POST", "/api/actions/create_knowledge_graph", input);
    const first = await create();
    expect(first.status).toBe(200);
    expect(first.body.destination).toContain("tab=documents");
    expect((await create()).body.destination).toBe(first.body.destination);
    const plan = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    expect(plan.execution).toEqual({ provider: "mock", model: "mock-1", evidenceGate: "flag", reviewPolicy: "accepted-only" });
    const preview = await c.json<{ data: { plan: CorpusPlan } }>("POST", "/api/actions/plan_graph_update", { projectId: graph.id });
    expect(preview.body.data.plan.hash).toBe(plan.hash);
    const start = await c.json<{ data: { run: RunView } }>("POST", "/api/actions/start_graph_update", {
      projectId: graph.id,
      planHash: plan.hash,
      requestId: "pizza_run_123",
    });
    expect(start.status).toBe(200);
    const run = start.body.data.run;
    expect(run.options).toMatchObject({ engine:"direct",verifyEvidence: false, resolveEntities: false, evidenceGate: "flag" });
    expect((await c.json("POST", cp + "/updates", { hash: plan.hash })).body).toMatchObject({ run: { id: run.id } });
    expect((await c.json("GET", path + "/runs")).body).toMatchObject({ runs: [{ id: run.id }] });
  } finally {
    await app.close();
  }
});

it("blocks a vanished CLI model and requires a fresh plan for a replacement", async () => {
  vi.stubEnv("LOCAL_CLI_ENABLED", "1");
  vi.stubEnv("ONTOLAB_CODEX_BIN", process.execPath);
  vi.stubEnv("ONTOLAB_CODEX_MODELS", "test-luna,test-terra");
  const app = await startApp();
  try {
    const { c, cp, path } = await seedPizza(app);
    const settings = (model: string) =>
      c.json("PUT", cp + "/settings", { provider: "codex-cli", model, chunking: { method: "section", maxChars: 12000, overlap: 0.12 } });
    const plan = async () => (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    expect((await settings("test-terra")).status).toBe(200);
    for (const source of (await plan()).sources)
      expect((await c.json("POST", cp + "/members/" + source.member.id + "/prepare", {})).status).toBe(200);
    const before = await plan();
    expect(before.errors).toEqual([]);
    vi.stubEnv("ONTOLAB_CODEX_MODELS", "test-luna");
    const blocked = await c.json("POST", cp + "/updates", { hash: before.hash });
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.body)).toContain("test-terra");
    expect((await settings("test-luna")).status).toBe(200);
    const after = await plan();
    expect(after.errors).toEqual([]);
    expect(after.hash).not.toBe(before.hash);
    expect((await c.json("POST", cp + "/updates", { hash: before.hash })).status).toBe(409);
    expect((await c.json("GET", path + "/runs")).body).toMatchObject({ runs: [] });
    const started = await c.json<{ run: RunView }>("POST", cp + "/updates", { hash: after.hash });
    expect(started.body.run.model).toBe("test-luna");
    vi.stubEnv("ONTOLAB_CODEX_MODELS", "test-other");
    const failed = await driveRun(c, started.body.run.projectId, started.body.run.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("test-luna");
    expect((await c.json("POST", path + "/runs/" + failed.id + "/retry")).status).toBe(400);
    vi.stubEnv("ONTOLAB_CODEX_MODELS", "test-luna,test-terra");
    await settings("test-terra");
    expect((await c.json("POST", path + "/runs/" + failed.id + "/retry")).status).toBe(409);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});

it("resumes a paused Pizza extraction on the worker without creating another run", async () => {
  const app = await startApp();
  const worker = startWorker(createLocalStore(app.dataDir), silentLogger, { autoStart: false, now: () => app.clock.now })!;
  try {
    const { c, cp, path } = await seedPizza(app);
    const { hash } = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const start = () => c.json<{ run: RunView }>("POST", cp + "/updates", { hash });
    const { run } = (await start()).body;
    const runPath = path + "/runs/" + run.id;
    await c.json("POST", runPath + "/advance");
    expect((await c.json("POST", runPath + "/pause")).status).toBe(200);
    expect((await start()).body.run).toMatchObject({ id: run.id, status: "paused" });
    expect((await c.json("POST", runPath + "/retry")).status).toBe(200);
    await worker.tick();
    const done = (await c.json<{ run: RunView }>("GET", runPath)).body.run;
    expect(done.status).toBe("ready_for_review");
    expect((await c.json("GET", path + "/runs")).body).toMatchObject({ runs: [{ id: run.id }] });
  } finally {
    await worker.stop();
    await app.close();
  }
});
it("refuses ambiguous graph update responses", () => {
  expect(updateOutcome({ upToDate: true })).toEqual({ kind: "current" });
  expect(() => updateOutcome({})).toThrow("Activity");
  expect(() => updateOutcome({ upToDate: true, run: { id: "duplicate" } as RunView })).toThrow("Activity");
});

it("releases a Pizza update reservation when run creation fails after preflight", async () => {
  const app = await startApp();
  try {
    const { c, cp } = await seedPizza(app);
    const { hash } = (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const start = () => c.json<{ run: RunView }>("POST", cp + "/updates", { hash });
    const create = vi.spyOn(runs, "createRun").mockRejectedValueOnce(new Error("provider changed during start"));
    expect((await start()).status).toBe(500);
    expect((await start()).body.run.model).toBe("mock-1");
    expect(create).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    await app.close();
  }
});
