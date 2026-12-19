import type { RouteCtx } from "../../api/context.ts";
import { HttpError } from "../../http.ts";
import { MAX_UPLOAD_BYTES } from "../../config.ts";
import { type Router, FileResponse, StatusResponse, headerString } from "../../router.ts";
import * as projects from "../projects/projects.ts";
import * as documents from "./documents.ts";
import * as research from "../answers/research.ts";
import * as templates from "../projects/templates.ts";

export function registerDocumentsRoutes(r: Router<RouteCtx>) {
  // documents
  r.post(
    "/api/projects/:pid/templates/:tid",
    async ({ svc, params }) => new StatusResponse(201, { revision: await templates.applyTemplate(svc, params.pid, params.tid) }),
  );
  r.get("/api/projects/:pid/documents", async ({ svc, params }) => ({ documents: await documents.listDocuments(svc, params.pid) }));
  r.post("/api/projects/:pid/documents", async ({ svc, params, req, raw }) => {
    if ((await projects.requireProject(svc, params.pid)).settings.corpus)
      throw new HttpError(409, "Upload sources through the corpus document list to preserve source membership and versions.");
    let name = headerString(req, "x-file-name") ?? "document";
    try {
      name = decodeURIComponent(name);
    } catch {
      /* keep the raw header */
    }
    const bytes = await raw(MAX_UPLOAD_BYTES);
    return new StatusResponse(201, { document: await documents.uploadDocument(svc, params.pid, name, bytes, { deferParsing: true }) });
  });
  r.get("/api/projects/:pid/documents/:did/text", async ({ svc, params }) => documents.documentText(svc, params.pid, params.did));
  r.get("/api/projects/:pid/research/chunk-models", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    return research.chunkModels();
  });
  r.get("/api/projects/:pid/research/chunking", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    return research.chunkDefaults();
  });
  r.post("/api/projects/:pid/documents/:did/chunk-preview", async ({ svc, params, json: body }) =>
    research.previewChunks(svc, params.pid, params.did, await body()),
  );
  r.post("/api/projects/:pid/documents/:did/chunk-variant", async ({ svc, params, json: body }) => {
    const b = await body();
    return { document: await research.saveChunkVariant(svc, params.pid, params.did, b.settings, b.textHash) };
  });
  r.get("/api/projects/:pid/documents/:did/file", async ({ svc, params }) => {
    const { bytes, doc } = await documents.documentFile(svc, params.pid, params.did);
    return new FileResponse(bytes, doc.mediaType, doc.name);
  });
  r.post("/api/projects/:pid/documents/:did/retry", async ({ svc, params }) => ({
    document: await documents.retryParse(svc, params.pid, params.did, true),
  }));
  r.post(
    "/api/projects/:pid/documents/:did/reprocess",
    async ({ svc, params }) => new StatusResponse(201, { document: await documents.reprocessDocument(svc, params.pid, params.did) }),
  );
  r.delete("/api/projects/:pid/documents/:did", async ({ svc, params }) => {
    await documents.removeDocument(svc, params.pid, params.did);
    return { ok: true };
  });
}
