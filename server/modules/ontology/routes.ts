import type { RouteCtx } from "../../api/context.ts";
import { optionalString, optionalStringArray } from "../extraction/validation.ts";
import { type Router } from "../../router.ts";
import * as requirements from "./requirements.ts";
import { str } from "../../api/strings.ts";

export function registerOntologyRoutes(r: Router<RouteCtx>) {
  // requirements: user stories -> competency questions (A1)
  r.put("/api/projects/:pid/requirements", async ({ svc, params, json: body }) => ({
    project: await requirements.saveRequirements(svc, params.pid, await body()),
  }));
  r.post("/api/projects/:pid/requirements/versions/:version/restore", async ({ svc, params }) => ({
    project: await requirements.restoreRequirements(svc, params.pid, Number(params.version)),
  }));
  r.post(
    "/api/projects/:pid/requirements/suggest-story",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return requirements.suggestStory(
        svc,
        params.pid,
        {
          story: optionalString(b.story, "story", { max: 1000 }),
          otherStories: optionalStringArray(b.otherStories, "otherStories"),
          provider: str(b.provider),
          model: str(b.model),
        },
        signal,
      );
    },
    { llm: true },
  );
  r.post(
    "/api/projects/:pid/requirements/generate",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return {
        project: await requirements.generateCqs(
          svc,
          params.pid,
          { stories: optionalStringArray(b.stories, "stories"), provider: str(b.provider), model: str(b.model) },
          signal,
        ),
      };
    },
    { llm: true },
  );
  // answerability: schema-level (terms + links) and data-level (stored query returns rows)
  r.post(
    "/api/projects/:pid/requirements/answerability",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return {
        project: await requirements.checkAnswerability(
          svc,
          params.pid,
          { provider: str(b.provider), model: str(b.model), refresh: b.refresh === true },
          signal,
        ),
      };
    },
    { llm: true },
  );
  r.post(
    "/api/projects/:pid/requirements/generate-from-tbox",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return {
        project: await requirements.generateCqsFromTBox(
          svc,
          params.pid,
          { provider: str(b.provider), model: str(b.model), max: typeof b.max === "number" ? b.max : undefined },
          signal,
        ),
      };
    },
    { llm: true },
  );
  r.post(
    "/api/projects/:pid/requirements/retranslate-stale",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return requirements.retranslateStale(svc, params.pid, { provider: str(b.provider), model: str(b.model) }, signal);
    },
    { llm: true },
  );
  r.post(
    "/api/projects/:pid/requirements/:cqId/translate",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return requirements.translateCq(svc, params.pid, params.cqId, { provider: str(b.provider), model: str(b.model) }, signal);
    },
    { llm: true },
  );
}
