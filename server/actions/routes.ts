import type { RouteCtx } from "../api/context.ts";
import { workspaceEvents, readState } from "./state.ts";
import { actionDefinitions, executeAction } from "./index.ts";
import { agentChat } from "./assistant.ts";
import { HttpError } from "../http.ts";
import { type Router, StreamResponse } from "../router.ts";
import * as projects from "../modules/projects/projects.ts";

export function registerActionsRoutes(r: Router<RouteCtx>) {
  r.get("/api/projects/:pid/agent/conversations/:thread", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    const saved = await readState(svc, `${params.pid}/agent/${params.thread}.json`);
    if (!saved) throw new HttpError(404, "Conversation not found.");
    return saved;
  });
  r.get("/api/projects/:pid/agent/events", async ({ svc, params }) => {
    await projects.requireProject(svc, params.pid);
    return new StreamResponse(async (emit, signal) => {
      emit({ type: "refresh" });
      await new Promise<void>((resolve) => {
        const changed = (owner: string, pid: string) => {
          if (owner === svc.user.id && pid === params.pid) emit({ type: "refresh" });
        };
        const timer = setInterval(() => emit({ type: "refresh" }), 15000);
        const close = () => {
          clearInterval(timer);
          workspaceEvents.off("changed", changed);
          resolve();
        };
        workspaceEvents.on("changed", changed);
        if (signal.aborted) close();
        else signal.addEventListener("abort", close, { once: true });
      });
    });
  });
  r.get("/api/actions", async () => ({ actions: actionDefinitions() }));
  r.post("/api/actions/:action", async ({ svc, params, json: body }) => executeAction(svc, params.action, await body()), {
    abortOnClose: false,
  });
  r.post("/api/projects/:pid/agent/chat", async ({ svc, params, json: body, signal }) => agentChat(svc, params.pid, await body(), signal), {
    llm: true,
  });
}
