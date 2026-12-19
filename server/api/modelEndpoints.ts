import { executionSettings, saveExecutionSettings } from "../executionSettings.ts";
import { deleteModelEndpoint, discoverModels, listModelEndpoints, saveModelEndpoint } from "../integrations/llm/customProviders.ts";
import type { Router } from "../router.ts";
import type { RouteCtx } from "./context.ts";

export function registerModelEndpoints(r: Router<RouteCtx>) {
  // Saved OpenAI-compatible endpoints. Responses never include the stored key.
  r.get("/api/execution-settings", async () => executionSettings());
  r.put("/api/execution-settings", async ({ json: body }) => saveExecutionSettings(await body()));
  r.get("/api/model-endpoints", async () => listModelEndpoints());
  r.post("/api/model-endpoints", async ({ svc, json: body }) => ({
    endpoint: await saveModelEndpoint(await body(), undefined, svc.now()),
  }));
  r.put("/api/model-endpoints/:eid", async ({ svc, params, json: body }) => ({
    endpoint: await saveModelEndpoint(await body(), params.eid, svc.now()),
  }));
  r.delete("/api/model-endpoints/:eid", async ({ params }) => deleteModelEndpoint(params.eid));
  r.post("/api/model-endpoints/discover", async ({ json: body, signal }) => discoverModels(await body(), signal));
}
