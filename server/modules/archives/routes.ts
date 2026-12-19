import type { RouteCtx } from "../../api/context.ts";
import { type Router, FileResponse } from "../../router.ts";
import * as archive from "./archive.ts";

export function registerArchivesRoutes(r: Router<RouteCtx>) {
  r.get("/api/projects/:pid/archive", async ({ svc, params }) => {
    const { bytes, filename } = await archive.exportArchive(svc, params.pid);
    return new FileResponse(bytes, "application/gzip", filename);
  });
}
