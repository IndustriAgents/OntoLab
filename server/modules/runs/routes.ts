import type { RouteCtx } from "../../api/context.ts";
import { extractionEngine, rejectArchivedExtraction } from "../extraction/autore.ts";
import { HttpError } from "../../http.ts";
import { requireString, optionalString, optionalStringArray } from "../extraction/validation.ts";
import { type Router, StatusResponse } from "../../router.ts";
import * as research from "../answers/research.ts";
import * as runs from "./runs.ts";
import * as review from "../review/review.ts";
import type { RunOptions } from "../../../shared/contracts/project.ts";
import { str } from "../../api/strings.ts";

export function registerRunsRoutes(r: Router<RouteCtx>) {
  // runs
  const runInput = (b: Record<string, unknown>): runs.CreateRunInput => {
    if (b.baseRevisionId !== undefined && b.baseRevisionId !== null && typeof b.baseRevisionId !== "string")
      throw new HttpError(400, "Starting version must be a revision ID or null.");
    const o = (b.options && typeof b.options === "object" ? b.options : {}) as Record<string, unknown>;
    const options: Partial<RunOptions> = {};
    if (b.kind !== "induction") {
      rejectArchivedExtraction(b);
      rejectArchivedExtraction(o);
      options.engine = extractionEngine(o.engine ?? b.engine);
    }
    options.reasoningEffort = optionalString(o.reasoningEffort, "reasoningEffort", { max: 20 });
    for (const k of [
      "reuseCache",
      "incremental",
      "relevanceScreen",
      "resolveEntities",
      "verifyEvidence",
      "cqGuided",
      "inductionAxioms",
      "repair",
      "strictGrounding",
    ] as const)
      if (typeof o[k] === "boolean") options[k] = o[k] as boolean;
    if (Array.isArray(o.grounding)) options.grounding = (o.grounding as unknown[]).filter((x): x is string => typeof x === "string");
    // ablation switches: the service keeps only values it knows
    if (typeof o.promptStyle === "string") options.promptStyle = o.promptStyle as RunOptions["promptStyle"];
    if (typeof o.schemaRetrieval === "string") options.schemaRetrieval = o.schemaRetrieval as RunOptions["schemaRetrieval"];
    if (typeof o.schemaTopK === "number") options.schemaTopK = o.schemaTopK;
    if (typeof o.evidenceGate === "string") options.evidenceGate = o.evidenceGate as RunOptions["evidenceGate"];
    if (Array.isArray(o.onlyChunks)) options.onlyChunks = (o.onlyChunks as unknown[]).filter((x): x is string => typeof x === "string");
    const ids = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === "string") : []);
    return {
      kind: b.kind === "induction" ? "induction" : "extraction",
      ...(b.baseRevisionId !== undefined
        ? { baseRevisionId: b.baseRevisionId === null ? null : requireString(b.baseRevisionId, "baseRevisionId", { max: 80 }) }
        : {}),
      sourceRunId: optionalString(b.sourceRunId, "sourceRunId", { max: 80 }),
      documentIds: ids(b.documentIds),
      mode: b.mode === "interactive" ? "interactive" : "automatic",
      provider: str(b.provider) ?? "",
      model: str(b.model) ?? "",
      vision: ids(b.vision),
      options,
    };
  };
  r.get("/api/projects/:pid/runs", async ({ svc, params }) => ({ runs: await runs.listRuns(svc, params.pid) }));
  r.post(
    "/api/projects/:pid/runs",
    async ({ svc, params, json: body }) => new StatusResponse(201, { run: await runs.createRun(svc, params.pid, runInput(await body())) }),
  );
  r.post("/api/projects/:pid/runs/estimate", async ({ svc, params, json: body }) => ({
    estimate: await runs.estimateRun(svc, params.pid, runInput(await body())),
  }));
  r.post("/api/projects/:pid/runs/:runId/proposals", async ({ svc, params, json: body }) => {
    const b = await body();
    return review.acceptProposals(
      svc,
      params.pid,
      params.runId,
      optionalStringArray(b.accept, "accept") ?? [],
      optionalStringArray(b.dismiss, "dismiss") ?? [],
    );
  });
  // the feedback loop: facts that waited for accepted terms become candidates on a new draft
  r.post("/api/projects/:pid/runs/:runId/replay", async ({ svc, params }) => review.replayRun(svc, params.pid, params.runId));
  r.get("/api/projects/:pid/runs/:runId", async ({ svc, params }) => ({ run: await runs.getRunView(svc, params.pid, params.runId) }));
  r.get("/api/projects/:pid/runs/:runId/research", async ({ svc, params }) => research.runResearch(svc, params.pid, params.runId));
  // One bounded step per request. Not tied to the client connection: a step
  // that has started is allowed to finish and checkpoint even if the tab closes.
  r.post("/api/projects/:pid/runs/:runId/advance", async ({ svc, params }) => runs.advanceRun(svc, params.pid, params.runId), {
    llm: true,
    unlimited: true,
    abortOnClose: false,
  });
  r.post("/api/projects/:pid/runs/:runId/pause", async ({ svc, params }) => ({ run: await runs.pauseRun(svc, params.pid, params.runId) }));
  r.post("/api/projects/:pid/runs/:runId/cancel", async ({ svc, params }) => ({
    run: await runs.cancelRun(svc, params.pid, params.runId),
  }));
  r.post("/api/projects/:pid/runs/:runId/retry", async ({ svc, params }) => ({ run: await runs.retryRun(svc, params.pid, params.runId) }));
  r.post("/api/projects/:pid/runs/:runId/answers", async ({ svc, params, json: body }) => {
    const b = await body();
    const answers = b.answers && typeof b.answers === "object" ? (b.answers as Record<string, string>) : {};
    return { run: await runs.answerQuestions(svc, params.pid, params.runId, answers, b.finish === true) };
  });
}
