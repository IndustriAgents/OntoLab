import type { RouteCtx } from "../../api/context.ts";
import { searchSavedEvidence, savedPassageContext } from "../evidence/sourceRetrieval.ts";
import { HttpError } from "../../http.ts";
import { requireString, optionalString } from "../extraction/validation.ts";
import { type Router, StreamResponse } from "../../router.ts";
import * as projects from "../projects/projects.ts";
import * as assistant from "./assistant.ts";
import * as graphChat from "../../services/graphChat.ts";
import { graphdbStatus } from "../../graphchat/graphdb.ts";
import type { AnswerRoute } from "../../../shared/contracts/project.ts";
import { str } from "../../api/strings.ts";

export function registerAnswersRoutes(r: Router<RouteCtx>) {
  // assistant
  // GraphDB connection (server-configured; users only pick a repository)
  r.get("/api/graphdb", async () => ({ graphdb: await graphdbStatus() }));

  r.get("/api/projects/:pid/conversations", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    return { conversations: await svc.store.conversations.list(params.pid) };
  });
  r.get("/api/projects/:pid/conversations/:cid", async ({ svc, params }) => {
    const c = await svc.store.conversations.get(params.pid, params.cid).catch(() => null);
    if (!c) throw new HttpError(404, "Conversation not found.");
    return { conversation: c };
  });
  r.delete("/api/projects/:pid/conversations/:cid", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    await svc.store.conversations.delete(params.pid, params.cid);
    return { ok: true };
  });
  r.post(
    "/api/projects/:pid/assistant/ask",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return assistant.ask(
        svc,
        params.pid,
        {
          question: requireString(b.question, "question", { max: 4000 }),
          conversationId: str(b.conversationId),
          revisionId: str(b.revisionId),
          provider: str(b.provider),
          model: str(b.model),
          route: (["single", "multi", "aggregate"] as const).find((x) => x === b.route) as AnswerRoute | undefined,
        },
        signal,
      );
    },
    { llm: true },
  );
  r.get("/api/projects/:pid/assistant/suggestions", async ({ svc, params, query }) => ({
    suggestions: await graphChat.suggestions(
      svc,
      params.pid,
      query.get("source") === "external" ? "external" : query.get("source") === "graphdb" ? "graphdb" : "project",
      query.get("rev") || undefined,
    ),
  }));
  r.post("/api/projects/:pid/revisions/:rid/evidence/search", async ({ svc, params, json: body }) => {
    const b = await body();
    return searchSavedEvidence(svc, params.pid, params.rid, requireString(b.query, "query", { max: 2000 }));
  });
  r.get("/api/projects/:pid/revisions/:rid/evidence/passages/:key", async ({ svc, params }) =>
    savedPassageContext(svc, params.pid, params.rid, params.key),
  );
  r.post("/api/projects/:pid/conversations/:cid/messages/:mid/citation-issues", async ({ svc, params, json: body }) => {
    const b = await body();
    return graphChat.reportCitationIssue(
      svc,
      params.pid,
      params.cid,
      params.mid,
      requireString(b.key, "key", { max: 100 }),
      requireString(b.reason, "reason", { max: 40 }),
    );
  });
  // Ask as graph chat: server-sent events, one per agent step, then "saved".
  r.post(
    "/api/projects/:pid/assistant/chat",
    async ({ svc, params, json: body }) => {
      const b = await body();
      const input: graphChat.ChatInput = {
        passageKey: optionalString(b.passageKey, "passageKey", { max: 80 }),
        question: requireString(b.question, "question", { max: 4000 }),
        conversationId: str(b.conversationId),
        revisionId: str(b.revisionId),
        provider: str(b.provider),
        model: str(b.model),
        source: b.source === "external" ? "external" : b.source === "graphdb" ? "graphdb" : "project",
      };
      return new StreamResponse(await graphChat.prepareChat(svc, params.pid, input));
    },
    { llm: true },
  );
  r.post(
    "/api/projects/:pid/assistant/propose",
    async ({ svc, params, json: body, signal }) => {
      const b = await body();
      return assistant.propose(
        svc,
        params.pid,
        {
          instruction: requireString(b.instruction, "instruction", { max: 10_000 }),
          conversationId: str(b.conversationId),
          revisionId: str(b.revisionId),
          provider: str(b.provider),
          model: str(b.model),
        },
        signal,
      );
    },
    { llm: true },
  );
}
