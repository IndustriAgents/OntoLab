import type { RouteCtx } from "../../api/context.ts";
import { inspectEvidence, parseEvidenceRequest, savedEvidenceText, evidenceOriginal, evidenceStructure } from "./evidenceInspector.ts";
import { HttpError } from "../../http.ts";
import { type Router, FileResponse } from "../../router.ts";

export function registerEvidenceRoutes(r: Router<RouteCtx>) {
  r.post("/api/projects/:pid/evidence/inspect", async ({ svc, params, json: body }) =>
    inspectEvidence(svc, params.pid, parseEvidenceRequest(await body())),
  );
  r.post("/api/projects/:pid/evidence/original", async ({ svc, params, json: body }) => {
    const { bytes, doc } = await evidenceOriginal(svc, params.pid, parseEvidenceRequest(await body()));
    return new FileResponse(bytes, doc.mediaType, doc.name);
  });
  r.post("/api/projects/:pid/evidence/structure", async ({ svc, params, json: body }) => {
    const b = await body();
    if (b.elementIndex !== undefined && typeof b.elementIndex !== "number") throw new HttpError(400, "Invalid structural location.");
    return evidenceStructure(svc, params.pid, parseEvidenceRequest(b), b.elementIndex ?? 0);
  });
  r.get("/api/projects/:pid/runs/:runId/documents/:did/evidence", async ({ svc, params }) =>
    savedEvidenceText(svc, params.pid, params.runId, params.did),
  );
}
