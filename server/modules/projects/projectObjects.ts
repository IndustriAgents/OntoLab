import { graphPageSize, type GraphCard } from "../../../shared/contracts/projectObjects.ts";
import type { ActivitySummary, ObjectPage, ProjectItem, SourceItem } from "../../../shared/contracts/projectObjects.ts";
import { isOntologyRevision } from "../../../shared/domain/runNavigation.ts";
import { HttpError } from "../../http.ts";
import type { ServiceCtx } from "../../services/context.ts";
import { requireProject } from "./projects.ts";
import { listCorpora } from "../corpus/corpora.ts";
import { withVersions } from "../revisions/revisions.ts";

async function scopesFor(ctx: ServiceCtx, id: string) {
  const parent = await requireProject(ctx, id);
  if (parent.settings.externalGraph || parent.settings.corpus) throw new HttpError(400, "Open the parent project.");
  return [parent, ...(await listCorpora(ctx, id)).filter((g) => !g.archived && g.settings.corpus?.parentProjectId === id)];
}

// Only summaries cross the wire. Scope IDs always come from the owner's project tree.
export async function activeWork(ctx: ServiceCtx, id: string) {
  const active: ActivitySummary[] = [];
  for (const scope of await scopesFor(ctx, id)) {
    for (const run of await ctx.store.runs.list(scope.id)) {
      if (!["queued", "running", "awaiting_answers", "paused"].includes(run.status)) continue;
      const { id: runId, kind, status, resultRevisionId, baseRevisionId, updatedAt, completedSteps } = run;
      const resumable = (status === "running" || status === "queued") && (!run.lease || new Date(run.lease.expiresAt) <= ctx.now());
      active.push({
        scope: { id: scope.id, name: scope.name },
        run: {
          id: runId,
          kind,
          status,
          resultRevisionId,
          baseRevisionId,
          updatedAt,
          completedSteps,
          resumable,
          stepCount: run.steps.length,
        },
      });
    }
  }
  return active.sort(
    (a, b) => Number(a.run.status === "paused") - Number(b.run.status === "paused") || b.run.updatedAt.localeCompare(a.run.updatedAt),
  );
}

export async function projectObjects(ctx: ServiceCtx, id: string, query: URLSearchParams): Promise<ObjectPage> {
  const view = query.get("view"),
    filter = query.get("scope"),
    term = query.get("q")?.trim().toLowerCase() ?? "";
  const requested = Number(query.get("page") ?? 1);
  if ((view !== "library" && view !== "review") || !Number.isSafeInteger(requested) || requested < 1 || term.length > 200)
    throw new HttpError(400, "Invalid project view, search or page.");
  const projects = await scopesFor(ctx, id);
  const parentRevisions = withVersions(await ctx.store.revisions.list(id));
  const versions = new Map(parentRevisions.map((r) => [r.id, r.tboxVersion ?? r.number]));
  const items: ProjectItem[] = [];
  for (const scope of projects) {
    if (filter && filter !== scope.id) continue;
    const owner = { scopeId: scope.id, scopeName: scope.name };
    const corpus = scope.settings.corpus;
    if (view === "library") {
      const heads = new Map(corpus?.members.filter((m) => !m.removed).map((m) => [m.headDocumentId, m]));
      for (const doc of await ctx.store.documents.list(scope.id)) {
        const member = heads.get(doc.id);
        if (corpus && !member) continue;
        const status: SourceItem["status"] =
          doc.processing || doc.parseState === "pending"
            ? "preparing"
            : doc.parseState === "failed"
              ? "failed"
              : doc.chunkCount
                ? "ready"
                : "unprepared";
        items.push({
          ...owner,
          id: doc.id,
          kind: "document",
          managed: !!corpus,
          name: doc.name,
          date: doc.createdAt,
          status,
          chunks: doc.chunkCount,
          version: member?.versions.find((v) => v.documentId === doc.id)?.number,
        });
      }
    } else {
      const drafts = (scope.id === id ? parentRevisions : await ctx.store.revisions.list(scope.id)).filter((r) => r.status === "draft");
      const alignments = new Map<string, string>();
      if (!corpus && drafts.length)
        for (const run of await ctx.store.runs.list(scope.id)) {
          if (run.kind === "alignment" && run.resultRevisionId) alignments.set(run.resultRevisionId, run.id);
        }
      for (const r of drafts) {
        const alignmentRunId = alignments.get(r.id);
        items.push({
          ...owner,
          id: r.id,
          kind: corpus ? "managedGraph" : alignmentRunId || isOntologyRevision(r) ? "ontology" : "projectGraph",
          name: r.summary || "Untitled draft",
          date: r.updatedAt,
          stale: r.parentId !== scope.currentRevisionId,
          candidates: r.stats.candidateFacts,
          entities: r.stats.individuals,
          classes: r.stats.classes,
          alignmentRunId,
        });
      }
    }
  }
  const matches = items
    .filter((o) => (o.name + " " + o.scopeName).toLowerCase().includes(term))
    .sort((a, b) =>
      a.scopeId === b.scopeId
        ? b.date.localeCompare(a.date) || a.id.localeCompare(b.id)
        : a.scopeName.localeCompare(b.scopeName) || a.scopeId.localeCompare(b.scopeId),
    );
  const pages = Math.max(1, Math.ceil(matches.length / 25)),
    page = Math.min(pages, requested);
  return {
    items: matches.slice((page - 1) * 25, page * 25),
    total: matches.length,
    page,
    pages,
    scopes: projects.map(({ id, name, settings }) => ({
      id,
      name,
      requestedOntologyVersion: settings.corpus ? versions.get(settings.corpus.requestedOntologyRevisionId) : undefined,
    })),
  };
}

// Resolve the tree before reading any child. Reject stale or foreign selections as a unit.
export async function graphResults(ctx: ServiceCtx, parentId: string, ids: string[]): Promise<GraphCard[]> {
  if (!ids.length || ids.length > graphPageSize || new Set(ids).size !== ids.length) throw new HttpError(400, "Invalid graph selection.");
  const children = new Map((await scopesFor(ctx, parentId)).slice(1).map((g) => [g.id, g]));
  const selected = ids.map((id) => {
    const child = children.get(id);
    if (!child) throw new HttpError(404, "Graph unavailable.");
    return child;
  });
  const repo = ctx.store.revisions;
  const rows = repo.graphResults
    ? await repo.graphResults(
        ids,
        selected.flatMap((g) => (g.currentRevisionId ? [g.currentRevisionId] : [])),
      )
    : [];
  if (!repo.graphResults) {
    // Bound local filesystem fan-out independently of the page size.
    for (let i = 0; i < ids.length; i += 4) {
      const batch = await Promise.all(ids.slice(i, i + 4).map((id) => repo.list(id)));
      for (const revisions of batch) for (const revision of revisions) rows.push(revision);
    }
  }
  return selected.map(({ id, currentRevisionId: current }) => ({
    id,
    current,
    results: rows
      .filter((r) => r.projectId === id && (r.status === "draft" || (r.id === current && !!r.number)))
      .map(({ id, parentId, number, status, summary, stats }) => ({
        id,
        parentId,
        number,
        status,
        summary,
        stats: { individuals: stats.individuals },
      })),
  }));
}
