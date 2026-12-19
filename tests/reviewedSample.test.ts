import { it, expect, vi } from "vitest";
import * as generation from "../server/integrations/llm/structured";
import { driveRun, startApp } from "./helpers";
import { listFacts } from "../shared/ontology/factReview";
import type { CorpusPlan } from "../shared/contracts/corpus";
import type { Project, RevisionWithContent, RunView } from "../shared/contracts/project";

const endpoint = "/api/projects/sample/reviewed";
type Sample = { project: Project; graphId: string; revisionId: string; draftId: string };
it("opens independently owned Pizza samples with cited accepted facts, a separate draft and no inference", async () => {
  const app = await startApp();
  const calls = vi.spyOn(generation, "callStructured").mockRejectedValue(new Error("No generation allowed"));
  try {
    const c = app.as("alice"),
      bob = app.as("bob");
    vi.stubEnv("REVIEWED_SAMPLE", "0");
    expect((await c.json("POST", endpoint)).status).toBe(404);
    vi.stubEnv("REVIEWED_SAMPLE", "1");
    const create = async (client: typeof c) => {
      const response = await client.json<Sample>("POST", endpoint);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return response.body;
    };
    const a = await create(c),
      b = await create(bob);
    const path = "/api/projects/" + a.graphId;
    expect((await c.json("GET", "/api/projects")).body.projects).toMatchObject([
      { id: a.project.id, documentCount: 0, graphDocumentCount: 2 },
    ]);
    expect(a.project.id).not.toBe(b.project.id);
    for (const key of ["graphId", "revisionId", "draftId"] as const) expect(a[key]).not.toBe(b[key]);
    expect((await bob.json("GET", path + "/corpus")).status).toBe(404);
    const revision = async (id: string) =>
      (await c.json<{ revision: RevisionWithContent }>("GET", path + "/revisions/" + id)).body.revision;
    const saved = await revision(a.revisionId);
    expect(saved).toMatchObject({ status: "committed", number: 1, content: { corpus: { ontology: { projectId: a.project.id } } } });
    const facts = listFacts(saved.content.abox!);
    expect(facts).toHaveLength(14);
    expect(facts.every((f) => f.status === "accepted" && f.by === "auto" && f.evidence.length > 0)).toBe(true);
    for (const f of facts) {
      for (const ev of f.evidence) {
        const response = await c.json("GET", path + "/corpus/evidence?run=" + ev.runId + "&document=" + ev.documentId);
        expect(response.status).toBe(200);
        expect(JSON.stringify(response.body)).toContain(ev.quote);
      }
    }
    const draft = await revision(a.draftId);
    expect(draft).toMatchObject({ status: "draft", parentId: saved.id, stats: { candidateFacts: 4 } });
    const proposals = listFacts(draft.content.abox!).filter((f) => f.status === "candidate");
    expect(proposals.every((f) => f.key.startsWith("garden#") && f.evidence[0]?.quote.includes("Garden"))).toBe(true);
    const sparql = "SELECT ?pizza WHERE { ?pizza a <http://example.org/pizza#Margherita> }";
    const query = async (id: string) => {
      const result = await c.json("POST", path + "/revisions/" + id + "/sparql", { sparql });
      expect(result.status).toBe(200);
      return JSON.stringify(result.body);
    };
    expect(await query(saved.id)).toContain("roma");
    expect(await query(draft.id)).not.toContain("garden");
    const decisions = proposals.map((f) => ({ key: f.key, status: "accepted" }));
    expect((await c.json("POST", path + "/revisions/" + draft.id + "/facts/review", { decisions })).status).toBe(200);
    expect(await query(draft.id)).toContain("garden");
    expect((await c.json("POST", path + "/revisions/" + draft.id + "/commit", { acknowledgedWarnings: true })).status).toBe(200);
    vi.stubEnv("REVIEWED_SAMPLE", "0");
    expect((await revision(saved.id)).contentHash).toBe(saved.contentHash);
    expect((await revision(draft.id)).status).toBe("committed");
    expect(calls).not.toHaveBeenCalled();
    calls.mockRestore();
    // A real user may later opt in to extraction. Only the test uses the mock provider.
    const cp = path + "/corpus";
    expect((await c.json("PUT", cp + "/settings", { provider: "mock", model: "mock-1" })).status).toBe(200);
    const readPlan = async () => (await c.json<CorpusPlan>("POST", cp + "/plan", {})).body;
    const original = await readPlan();
    const dinner = original.sources.find((s) => s.member.name === "dinner-v2.txt")!;
    expect(
      (
        await c.upload(
          cp + "/documents?member=" + dinner.member.id,
          "revision.txt",
          "Garden is a Margherita with tomato on a thin base.",
          false,
        )
      ).status,
    ).toBe(201);
    await app.processDocuments();
    const plan = await readPlan();
    expect(plan.errors).toEqual([]);
    expect(plan.processDocumentIds).toHaveLength(1);
    const { run } = (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash: plan.hash })).body;
    expect((await driveRun(c, a.graphId, run.id)).status).toBe("ready_for_review");
  } finally {
    vi.unstubAllEnvs();
    calls.mockRestore();
    await app.close();
  }
});
