import { createHash } from "node:crypto";
import { MAX_UPLOAD_BYTES } from "../../config.ts";
import { HttpError } from "../../http.ts";
import type { ServiceCtx } from "../../services/context.ts";
import { requireProject } from "../projects/projects.ts";
import { requireDocument } from "./documents.ts";
import { addCorpusDocument, listCorpora, requireCorpus, matchingVersion } from "../corpus/corpora.ts";
import type { ReusePreview } from "../../../shared/contracts/projectObjects.ts";

async function original(ctx: ServiceCtx, parentId: string, documentId: string, expected?: string) {
  if (process.env.DOCUMENT_REUSE === "0") throw new HttpError(404, "Document reuse is disabled.");
  const parent = await requireProject(ctx, parentId);
  if (parent.archived || parent.settings.corpus || parent.settings.externalGraph)
    throw new HttpError(409, "Choose an active project document.");
  const doc = await requireDocument(ctx, parentId, documentId);
  if (doc.projectId !== parentId) throw new HttpError(404, "Document not found.");
  if (expected !== undefined && expected !== doc.checksum) throw new HttpError(409, "Source changed. Select the document again.");
  if (doc.sizeBytes > MAX_UPLOAD_BYTES) throw new HttpError(413, "Source exceeds the upload limit.");
  const bytes = await ctx.store.blobs.get(doc.storagePath);
  if (!bytes) throw new HttpError(410, "The original file is no longer in storage.");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new HttpError(413, "Source exceeds the upload limit.");
  if (createHash("sha256").update(bytes).digest("hex") !== doc.checksum)
    throw new HttpError(409, "Original file does not match the stored checksum.");
  return { doc, bytes };
}

export async function previewReuse(ctx: ServiceCtx, parentId: string, documentId: string): Promise<ReusePreview> {
  const { doc } = await original(ctx, parentId, documentId);
  const targets = (await listCorpora(ctx, parentId)).flatMap((g) => {
    const meta = g.settings.corpus;
    if (g.archived || !meta || meta.parentProjectId !== parentId) return [];
    const match = matchingVersion(meta, doc.checksum);
    return [
      {
        id: g.id,
        name: g.name,
        sameName: meta.members.some((m) => !m.removed && m.name === doc.name),
        state: match?.state,
        version: match?.version.number,
      },
    ];
  });
  return { checksum: doc.checksum, sizeBytes: doc.sizeBytes, targets };
}

export async function reuseDocument(ctx: ServiceCtx, graphId: string, documentId: string, expectedChecksum: string) {
  const graph = await requireCorpus(ctx, graphId);
  if (graph.archived || graph.settings.externalGraph || !graph.currentRevisionId)
    throw new HttpError(409, "Choose an active managed graph.");
  const { doc, bytes } = await original(ctx, graph.settings.corpus!.parentProjectId, documentId, expectedChecksum);
  return addCorpusDocument(ctx, graphId, doc.name, bytes);
}
