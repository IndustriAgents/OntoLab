import type { RouteCtx } from "./context.ts";
import type { Router } from "../router.ts";
import { HttpError } from "../http.ts";
import { requireString } from "../modules/extraction/validation.ts";
import { isLocalCliConnection } from "../cli/localAccess.ts";
import { decide, decisionConnection, scheduledDecision } from "../decisions/client.ts";
import { getEmbedder } from "../ml/embeddings.ts";
import { lexicalEntailment } from "../ml/nli.ts";

// Explicit service calls have no project, run or graph state.
export function registerServiceRoutes(router: Router<RouteCtx>) {
  const local = ({ req }: RouteCtx) => {
    if (!isLocalCliConnection(req.headers.host, req.socket.remoteAddress))
      throw new HttpError(403, "This service is only available on the local server.");
  };
  router.post(
    "/api/services/decision",
    async (ctx) => {
      local(ctx);
      const body = await ctx.json();
      const state = requireString(body.state, "state", { max: 32000 });
      const instructions = requireString(body.question, "question", { max: 2000 });
      const connection = await decisionConnection();
      if (!connection.available || !connection.connectionId)
        throw new HttpError(503, connection.message ?? "Decision service unavailable.");
      const { connectionId, model } = connection;
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)]);
      const result = await scheduledDecision(
        () =>
          decide(
            { connectionId },
            state,
            {
              answer: { type: "noul", instructions, criteria: { false: "The answer is no.", true: "The answer is yes." } },
            },
            signal,
          ),
        signal,
      );
      return { model, ...result };
    },
    { llm: true },
  );
  router.post(
    "/api/services/embeddings",
    async (ctx) => {
      local(ctx);
      const { texts } = await ctx.json();
      if (!Array.isArray(texts) || !texts.length || texts.length > 32) throw new HttpError(400, "Supply 1–32 texts.");
      const inputs = texts.map((text) => requireString(text, "text", { max: 4000 }));
      const embedder = getEmbedder();
      if (!embedder) throw new HttpError(503, "Embeddings are disabled.");
      const vectors = await embedder.embed(inputs);
      return { model: embedder.id, vectors: vectors.map((v) => Array.from(v)) };
    },
    { llm: true },
  );
  router.post("/api/services/lexical", async (ctx) => {
    const b = await ctx.json();
    const premise = requireString(b.premise, "premise", { max: 32000 });
    const hypothesis = requireString(b.hypothesis, "hypothesis", { max: 4000 });
    return { score: lexicalEntailment(premise, hypothesis) };
  });
}
