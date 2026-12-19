import type { RouteCtx } from "../../api/context.ts";
import { createReviewedSample } from "./reviewedSample.ts";
import { requireString } from "../extraction/validation.ts";
import { MAX_ARCHIVE_BYTES } from "../../config.ts";
import { type Router, StatusResponse } from "../../router.ts";
import * as projects from "./projects.ts";
import * as archive from "../archives/archive.ts";
import * as templates from "./templates.ts";
import { str } from "../../api/strings.ts";

export function registerProjectsRoutes(r: Router<RouteCtx>) {
  // projects
  r.get("/api/projects", async ({ svc }) => ({ projects: await projects.listProjects(svc) }));
  r.post(
    "/api/projects",
    async ({ svc, json: body }) => new StatusResponse(201, { project: await projects.createProject(svc, await body()) }),
  );
  r.post("/api/projects/sample/reviewed", async ({ svc }) => new StatusResponse(201, await createReviewedSample(svc)));
  r.post("/api/projects/sample", async ({ svc }) => new StatusResponse(201, { project: await projects.createSampleProject(svc) }));
  r.get("/api/templates", async () => ({ templates: await templates.listTemplates() }));
  r.post("/api/projects/template", async ({ svc, json: body }) => {
    const b = await body();
    return new StatusResponse(201, {
      project: await templates.createFromTemplate(svc, requireString(b.templateId, "templateId", { max: 60 }), str(b.name)),
    });
  });
  r.post(
    "/api/projects/import",
    async ({ svc, raw }) => new StatusResponse(201, { project: await archive.importArchive(svc, await raw(MAX_ARCHIVE_BYTES)) }),
  );
  r.get("/api/projects/:pid", async ({ svc, params }) => ({ project: await projects.requireProject(svc, params.pid) }));
  r.patch("/api/projects/:pid", async ({ svc, params, json: body }) => ({
    project: await projects.updateProject(svc, params.pid, await body()),
  }));
  r.delete("/api/projects/:pid", async ({ svc, params }) => {
    await projects.deleteProject(svc, params.pid);
    return { ok: true };
  });
}
