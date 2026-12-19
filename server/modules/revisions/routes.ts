import type { RouteCtx } from "../../api/context.ts";
import { saveVersion } from "../../actions/saveVersion.ts";
import { HttpError } from "../../http.ts";
import { requireString } from "../extraction/validation.ts";
import { type Router, FileResponse, StatusResponse } from "../../router.ts";
import * as revisions from "./revisions.ts";
import * as validation from "../ontology/validation.ts";
import * as graphChat from "../../services/graphChat.ts";
import * as archive from "../archives/archive.ts";
import { str } from "../../api/strings.ts";

export function registerRevisionsRoutes(r: Router<RouteCtx>) {
  // revisions
  r.get("/api/projects/:pid/revisions", async ({ svc, params }) => ({ revisions: await revisions.listRevisions(svc, params.pid) }));
  r.post("/api/projects/:pid/revisions", async ({ svc, params, json: body }) => {
    const b = await body();
    const source = (["manual", "import", "ontology"] as const).find((s) => s === b.source) ?? "manual";
    const rev = await revisions.createRevision(svc, params.pid, {
      content: revisions.parseContent(b.content),
      source,
      summary: str(b.summary) ?? "",
    });
    return new StatusResponse(201, { revision: rev });
  });
  r.get("/api/projects/:pid/revisions/:rid", async ({ svc, params }) => ({
    revision: await revisions.requireRevision(svc, params.pid, params.rid),
  }));
  r.put("/api/projects/:pid/revisions/:rid", async ({ svc, params, json: body }) => {
    const b = await body();
    return {
      revision: await revisions.updateDraft(
        svc,
        params.pid,
        params.rid,
        revisions.parseContent(b.content),
        str(b.summary),
        false,
        str(b.expectedHash),
      ),
    };
  });
  r.delete("/api/projects/:pid/revisions/:rid", async ({ svc, params }) => {
    await revisions.discardDraft(svc, params.pid, params.rid);
    return { ok: true };
  });
  r.post("/api/projects/:pid/revisions/:rid/commit", async ({ svc, params, json: body }) => {
    const b = await body().catch(() => ({}) as Record<string, unknown>);
    return saveVersion(svc, params.pid, params.rid, {
      expectedHash: str(b.expectedHash),
      acknowledged: b.acknowledged === true,
      acknowledgedWarnings: b.acknowledgedWarnings === true,
    });
  });
  r.post("/api/projects/:pid/revisions/:rid/rebase", async ({ svc, params }) => ({
    revision: await revisions.rebaseDraft(svc, params.pid, params.rid),
  }));
  r.post("/api/projects/:pid/revisions/:rid/restore", async ({ svc, params }) => ({
    revision: await revisions.restoreRevision(svc, params.pid, params.rid),
  }));
  r.get("/api/projects/:pid/revisions/:rid/diff", async ({ svc, params, query }) => ({
    diff: await revisions.compareRevisions(svc, params.pid, query.get("from") || null, params.rid),
  }));
  r.post("/api/projects/:pid/revisions/:rid/validate", async ({ svc, params, json: body }) => {
    const b = await body();
    const queries = Array.isArray(b.queries)
      ? (b.queries as { question?: unknown; sparql?: unknown }[])
          .filter((q) => typeof q?.question === "string")
          .map((q) => ({ question: q.question as string, sparql: str(q.sparql) }))
      : [];
    return { report: await validation.validateRevision(svc, params.pid, params.rid, queries) };
  });
  r.post("/api/projects/:pid/revisions/:rid/check", async ({ svc, params }) => ({
    check: await validation.checkDraft(svc, params.pid, params.rid),
  }));
  r.get("/api/projects/:pid/revisions/:rid/report", async ({ svc, params }) => ({
    report: await validation.latestReport(svc, params.pid, params.rid),
  }));
  r.get("/api/projects/:pid/revisions/:rid/report/download", async ({ svc, params, query }) => {
    const out = await validation
      .latestReport(svc, params.pid, params.rid)
      .then(() => archive.exportReport(svc, params.pid, params.rid, query.get("format") === "md" ? "md" : "json"));
    return new FileResponse(out.body, out.contentType, out.filename);
  });
  r.post(
    "/api/projects/:pid/revisions/:rid/cq",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return validation.askCompetencyQuestion(
        svc,
        params.pid,
        params.rid,
        requireString(b.question, "question", { max: 2000 }),
        str(b.provider),
        str(b.model),
        signal,
      );
    },
    { llm: true },
  );
  r.post("/api/projects/:pid/revisions/:rid/sparql", async ({ svc, params, json: body }) => {
    const b = await body();
    try {
      return await validation.runQuery(svc, params.pid, params.rid, requireString(b.sparql, "sparql", { max: 20_000 }));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e instanceof Error ? e.message : "Query failed");
    }
  });
  r.post("/api/projects/:pid/revisions/:rid/graphdb", async ({ svc, params, json: body }) => {
    const b = await body();
    return {
      graphdb: await graphChat.publishToGraphDb(svc, params.pid, params.rid, {
        repository: str(b.repository),
        graph: typeof b.graph === "string" ? b.graph : undefined,
        acknowledged: b.acknowledged === true,
      }),
    };
  });
  r.get("/api/projects/:pid/revisions/:rid/export", async ({ svc, params, query }) => {
    const scope = (["abox", "tbox", "combined"] as const).find((s) => s === query.get("scope")) ?? "combined";
    const provenance = (["none", "source", "reified"] as const).find((p) => p === query.get("provenance")) ?? "source";
    const out = await archive.exportTurtle(svc, params.pid, params.rid, scope, query.get("ack") === "1", { provenance });
    return new FileResponse(out.turtle, "text/turtle; charset=utf-8", out.filename);
  });
}
