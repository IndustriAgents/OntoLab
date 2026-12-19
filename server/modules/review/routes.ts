import type { RouteCtx } from "../../api/context.ts";
import { requireString, optionalStringArray } from "../extraction/validation.ts";
import { type Router, StatusResponse } from "../../router.ts";
import * as alignmentRuns from "../alignment/alignmentRuns.ts";
import * as runs from "../runs/runs.ts";
import * as semantic from "./semanticReview.ts";
import * as review from "./review.ts";
import type { AlignmentReviewInput } from "../../../shared/contracts/alignment.ts";
import { str } from "../../api/strings.ts";

export function registerReviewRoutes(r: Router<RouteCtx>) {
  // ontology review (A3, A4, A6) and entity-resolution decisions (B3)
  r.get("/api/projects/:pid/revisions/:rid/pitfalls", async ({ svc, params }) => ({
    pitfalls: await review.revisionPitfalls(svc, params.pid, params.rid),
  }));
  r.get("/api/projects/:pid/revisions/:rid/semantic-review", async ({ svc, params }) => ({
    findings: await semantic.latestSemanticReview(svc, params.pid, params.rid),
  }));
  r.post(
    "/api/projects/:pid/revisions/:rid/semantic-review",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return {
        findings: await semantic.semanticReview(svc, params.pid, params.rid, { provider: str(b.provider), model: str(b.model) }, signal),
      };
    },
    { llm: true },
  );
  r.get(
    "/api/projects/:pid/revisions/:rid/reuse",
    async ({ svc, params }) => ({ suggestions: await review.reuseSuggestions(svc, params.pid, params.rid) }),
    { llm: true },
  );
  r.post("/api/projects/:pid/revisions/:rid/reuse", async ({ svc, params, json: body }) => {
    const b = await body();
    return {
      revision: await review.acceptReuse(svc, params.pid, params.rid, {
        term: requireString(b.term, "term", { max: 2000 }),
        iri: requireString(b.iri, "iri", { max: 2000 }),
        kind: b.kind === "property" ? "property" : "class",
      }),
    };
  });
  r.post(
    "/api/projects/:pid/revisions/:rid/align",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      const input = {
        sourceModules: optionalStringArray(b.sourceModules, "sourceModules") ?? [],
        targetModules: optionalStringArray(b.targetModules, "targetModules") ?? [],
        matchers:
          b.matchers && typeof b.matchers === "object"
            ? Object.fromEntries(
                ["lexical", "semantic", "structural"].map((key) => [key, (b.matchers as Record<string, unknown>)[key] !== false]),
              )
            : undefined,
        provider: str(b.provider),
        model: str(b.model),
        maxSource: b.maxSource as number | null | undefined,
        expectedHash: str(b.expectedHash),
      };
      return { revision: await review.alignModules(svc, params.pid, params.rid, input, signal) };
    },
    { llm: true },
  );
  r.post("/api/projects/:pid/revisions/:rid/align/estimate", async ({ svc, params, json: body }) => {
    const b = await body();
    return { estimate: await alignmentRuns.estimateAlignment(svc, params.pid, params.rid, b.setup, str(b.expectedHash)) };
  });
  r.post("/api/projects/:pid/revisions/:rid/align/runs", async ({ svc, params, json: body }) => {
    const b = await body();
    const run = await alignmentRuns.createAlignmentRun(svc, params.pid, params.rid, b.setup, str(b.expectedHash));
    return new StatusResponse(201, { run: runs.toView(run, [], svc.now()) });
  });
  r.post("/api/projects/:pid/revisions/:rid/align/setup", async ({ svc, params, json: body }) => {
    const b = await body();
    return { revision: await review.saveAlignmentSetup(svc, params.pid, params.rid, b.setup, str(b.expectedHash)) };
  });
  r.post("/api/projects/:pid/revisions/:rid/align/review", async ({ svc, params, json: body }) => {
    const b = await body();
    return {
      revision: await review.reviewAlignment(svc, params.pid, params.rid, {
        action: requireString(b.action, "action") as AlignmentReviewInput["action"],
        ids: optionalStringArray(b.ids, "ids"),
        source: str(b.source),
        target: str(b.target),
        relation: str(b.relation) as AlignmentReviewInput["relation"],
        note: str(b.note),
        expectedHash: str(b.expectedHash),
      }),
    };
  });
  r.post("/api/projects/:pid/revisions/:rid/align/accept", async ({ svc, params, json: body }) => {
    const b = await body();
    return {
      revision: await review.acceptAlignment(svc, params.pid, params.rid, optionalStringArray(b.ids, "ids") ?? [], {
        force: b.force === true,
      }),
    };
  });
  // per-fact review: a queue of facts (least certain first) and accept/reject decisions
  r.get("/api/projects/:pid/revisions/:rid/facts", async ({ svc, params, query }) => {
    const status = query.get("status");
    const pick = status === "accepted" || status === "rejected" || status === "all" ? status : "candidate";
    return review.factQueue(svc, params.pid, params.rid, pick, Number(query.get("limit")) || 500);
  });
  r.post("/api/projects/:pid/revisions/:rid/facts/review", async ({ svc, params, json: body }) => {
    const b = await body();
    const decisions = Array.isArray(b.decisions)
      ? (b.decisions as { key?: unknown; status?: unknown; reason?: unknown }[])
          .filter((d) => typeof d?.key === "string" && (d.status === "accepted" || d.status === "rejected" || d.status === "candidate"))
          .slice(0, 2000)
          .map((d) => ({
            key: d.key as string,
            status: d.status as "accepted" | "rejected" | "candidate",
            ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
          }))
      : [];
    return review.reviewFacts(svc, params.pid, params.rid, decisions);
  });
  r.post("/api/projects/:pid/revisions/:rid/merges", async ({ svc, params, json: body }) => {
    const b = await body();
    const decisions = Array.isArray(b.decisions)
      ? (b.decisions as { id?: unknown; decision?: unknown; keep?: unknown }[])
          .filter((d) => typeof d?.id === "string" && (d.decision === "merge" || d.decision === "distinct"))
          .map((d) => ({
            id: d.id as string,
            decision: d.decision as "merge" | "distinct",
            ...(typeof d.keep === "string" ? { keep: d.keep } : {}),
          }))
      : [];
    return {
      revision: await review.decideMerges(svc, params.pid, params.rid, { decisions, applyRecommended: b.applyRecommended === true }),
    };
  });
}
