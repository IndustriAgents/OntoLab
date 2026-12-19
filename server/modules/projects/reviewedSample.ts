import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HttpError } from "../../http.ts";
import { importArchive } from "../archives/archive.ts";
import { deleteProject, SAMPLES_DIR } from "./projects.ts";
import type { ServiceCtx } from "../../services/context.ts";

export const reviewedSampleEnabled = () => process.env.REVIEWED_SAMPLE === "1";

export async function createReviewedSample(ctx: ServiceCtx) {
  if (!reviewedSampleEnabled()) throw new HttpError(404, "Reviewed sample preview is disabled.");
  const bytes = await readFile(join(SAMPLES_DIR, "pizza-v1.json.gz")).catch(() => {
    throw new HttpError(500, "The reviewed sample is unavailable on this server.");
  });
  const project = await importArchive(ctx, bytes);
  try {
    const graph = (await ctx.store.projects.list()).find((g) => g.settings.corpus?.parentProjectId === project.id);
    if (!graph?.currentRevisionId) throw new HttpError(500, "The reviewed sample graph is missing.");
    const revisions = await ctx.store.revisions.list(graph.id);
    const saved = await ctx.store.revisions.get(graph.id, graph.currentRevisionId);
    const individual = saved?.content.abox?.individuals.find((i) => i.review?.status === "accepted" && i.evidence?.length);
    const draft = revisions.find((r) => r.parentId === saved?.id && r.status === "draft");
    if (!individual || saved?.status !== "committed" || !saved.stats.acceptedAssertions || !draft?.stats.candidateFacts)
      throw new HttpError(500, "The reviewed example is incomplete.");
    return { project, individualId: individual.id, graphId: graph.id, revisionId: saved.id, draftId: draft.id };
  } catch (error) {
    await deleteProject(ctx, project.id);
    throw error;
  }
}
