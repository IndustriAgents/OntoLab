import { legacyRoutes } from "./api/legacy.ts";
import { registerActionsRoutes } from "./actions/routes.ts";
import { registerEvidenceRoutes } from "./modules/evidence/routes.ts";
import { registerProjectsRoutes } from "./modules/projects/routes.ts";
import { registerOntologyRoutes } from "./modules/ontology/routes.ts";
import { registerArchivesRoutes } from "./modules/archives/routes.ts";
import { registerDocumentsRoutes } from "./modules/documents/routes.ts";
import { registerRevisionsRoutes } from "./modules/revisions/routes.ts";
import { registerReviewRoutes } from "./modules/review/routes.ts";
import { registerRunsRoutes } from "./modules/runs/routes.ts";
import { registerAnswersRoutes } from "./modules/answers/routes.ts";
import { registerModelEndpoints } from "./api/modelEndpoints.ts";
import type { RouteCtx } from "./api/context.ts";
import { registerServiceRoutes } from "./api/serviceRoutes.ts";
import { reviewedSampleEnabled } from "./modules/projects/reviewedSample.ts";
import { registerConnectionRoutes } from "./connections/routes.ts";
import { serveDocumentation } from "./documentation.ts";
import { registerCorpusRoutes } from "./modules/corpus/routes.ts";
import { registerEvaluationRoutes } from "./modules/evaluation/routes.ts";
import type http from "node:http";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, sep, extname } from "node:path";
import { listProviders, ProviderError, TruncatedOutputError } from "./integrations/llm/index.ts";
import { isLocalCliConnection } from "./cli/localAccess.ts";
import { localCliEnabled } from "./cli/catalog.ts";
import { HttpError, json, send, readJsonBody, readRawBody, checkAuth, clientKey, rateLimit, withSlot, logCall } from "./http.ts";
import {
  BASE_PATH,
  MAX_GRAPH_NODES,
  MAX_UPLOAD_BYTES,
  MAX_DOCUMENTS_PER_PROJECT,
  MAX_SOURCES_PER_CORPUS,
  STORAGE_QUOTA_BYTES,
  PARSER_URL,
  EMBEDDINGS_BACKEND,
  NLI_BACKEND,
  REUSE_SOURCES,
} from "./config.ts";
import { Router, FileResponse, StatusResponse, StreamResponse, headerString } from "./router.ts";
import { ConflictError, NotFoundError, type Store } from "./store/types.ts";
import type { Authenticator } from "./auth.ts";
import { consoleLogger, type Logger, type ServiceCtx } from "./services/context.ts";
import { graphdbConfigured } from "./graphchat/graphdb.ts";
import { effectiveTier } from "./modules/ontology/reasoner.ts";
import { availableSources } from "./modules/extraction/grounding.ts";
import type { ClientConfig } from "../shared/contracts/project.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

/** dist/ next to the bundled server (Docker: /app/dist) or one level up from server/ (tsx). */
function defaultDist(): string {
  const here = resolve(import.meta.dirname, "dist");
  return existsSync(here) ? here : resolve(import.meta.dirname, "..", "dist");
}

export interface AppDeps {
  store: Store;
  auth: Authenticator;
  log?: Logger;
  now?: () => Date;
  distDir?: string;
  docsDir?: string;
  /** the background worker is running (the browser need not drive runs) */
  workerEnabled?: boolean;
  shutdownSignal?: AbortSignal;
  /** Override the configured mount prefix for a specific app instance. */
  basePath?: string;
}

/* ───────────────────────── project API ───────────────────────── */

function buildRouter(): Router<RouteCtx> {
  const r = new Router<RouteCtx>();
  registerActionsRoutes(r);
  registerCorpusRoutes(r);
  registerServiceRoutes(r);
  registerEvaluationRoutes(r);
  registerConnectionRoutes(r);
  registerModelEndpoints(r);
  registerEvidenceRoutes(r);
  r.get("/api/me", async ({ svc }) => ({ user: svc.user }));
  // The desktop server intercepts this route with its local MCP capability.
  // Web clients get an explicit unavailable state, not a generic HTTP error.
  r.get("/api/local-mcp", async () => ({ available: false, connections: [], projects: [] }));
  r.get("/api/usage", async ({ svc }) => ({ ...(await svc.store.usage()), quotaBytes: STORAGE_QUOTA_BYTES }));

  registerProjectsRoutes(r);
  registerOntologyRoutes(r);
  registerArchivesRoutes(r);
  registerDocumentsRoutes(r);
  registerRevisionsRoutes(r);
  registerReviewRoutes(r);
  registerRunsRoutes(r);
  registerAnswersRoutes(r);
  return r;
}

/* ───────────────────────── app ───────────────────────── */

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function clientConfig(workerEnabled: boolean): ClientConfig {
  return {
    auth: { mode: "local" },
    limits: {
      maxFileBytes: MAX_UPLOAD_BYTES,
      maxDocumentsPerProject: MAX_DOCUMENTS_PER_PROJECT,
      maxSourcesPerCorpus: MAX_SOURCES_PER_CORPUS,
      storageQuotaBytes: STORAGE_QUOTA_BYTES,
      maxGraphNodes: MAX_GRAPH_NODES,
    },
    features: {
      reviewedSample: reviewedSampleEnabled(),
      documentReuse: process.env.DOCUMENT_REUSE !== "0",
      objectNavigation: process.env.OBJECT_NAVIGATION !== "0",
      worker: workerEnabled,
      docling: !!PARSER_URL,
      embeddings: EMBEDDINGS_BACKEND,
      nli: NLI_BACKEND,
      grounding: availableSources(["wikidata", "geonames", "umls"]),
      reuse: REUSE_SOURCES,
      graphdb: graphdbConfigured(),
      reasoner: effectiveTier(),
    },
  };
}

function errorStatus(e: unknown, aborted: boolean): { status: number; message: string } {
  if (e instanceof HttpError) return { status: e.status, message: e.message };
  if (e instanceof NotFoundError) return { status: 404, message: e.message };
  if (e instanceof ConflictError) return { status: 409, message: e.message };
  if (aborted) return { status: 499, message: "cancelled" };
  if (e instanceof TruncatedOutputError) return { status: 502, message: e.message };
  if (e instanceof ProviderError)
    return { status: e.status === 499 ? 499 : e.status >= 400 && e.status < 600 ? e.status : 502, message: e.message };
  return { status: 500, message: "Something went wrong on the server." };
}

export function createApp(deps: AppDeps): http.RequestListener {
  const log = deps.log ?? consoleLogger;
  const now = deps.now ?? (() => new Date());
  const dist = deps.distDir ?? defaultDist();
  const docs = deps.docsDir ?? join(dist, "docs");
  const basePath = deps.basePath ?? BASE_PATH;
  const router = buildRouter();

  async function serveStatic(pathname: string, res: http.ServerResponse): Promise<void> {
    let relative: string;
    try {
      relative = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      send(res, 400, "Invalid request path", "text/plain");
      return;
    }
    const target = relative || "index.html";
    const filePath = resolve(dist, target);
    if (filePath !== dist && !filePath.startsWith(dist + sep)) {
      send(res, 403, "Forbidden", "text/plain");
      return;
    }
    try {
      const info = await stat(filePath);
      if (info.isFile()) {
        const data = await readFile(filePath);
        const cache = /\/assets\//.test(pathname) ? "public, max-age=31536000, immutable" : "no-cache";
        send(res, 200, data, MIME[extname(filePath)] || "application/octet-stream", { "cache-control": cache });
        return;
      }
    } catch {
      // fall through
    }
    // A missing file with an extension is a genuine 404; extension-less paths
    // are client routes (/p/<id>/documents …) and get the SPA shell.
    if (extname(filePath)) {
      send(res, 404, "Not found", "text/plain");
      return;
    }
    try {
      const data = await readFile(join(dist, "index.html"));
      send(res, 200, data, MIME[".html"], { "cache-control": "no-cache" });
    } catch {
      send(res, 404, "Build not found. Run `npm run build` first (dev uses Vite on :5173).", "text/plain");
    }
  }

  async function handleLegacy(
    pathname: string,
    route: (typeof legacyRoutes)[string],
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const started = Date.now();
    let status = 200;
    let provider: string | undefined;
    let model: string | undefined;
    let usage: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number } | undefined;
    let errorMessage: string | undefined;
    const controller = new AbortController();
    const onClose = () => controller.abort();
    req.on("aborted", onClose);
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const authed = await deps.auth.authenticate(req);
      if (!authed) throw new HttpError(401, "Sign in to use OntoLab.");
      const body = await readJsonBody<Record<string, unknown>>(req);
      provider = typeof body.provider === "string" ? body.provider : undefined;
      model = typeof body.model === "string" ? body.model : undefined;
      const result = route.llm
        ? await withSlot(() => route.handler(body, { signal: controller.signal }))
        : await route.handler(body, { signal: controller.signal });
      usage = (result as { usage?: typeof usage }).usage;
      if (!res.writableEnded) json(res, result);
    } catch (e) {
      const mapped = errorStatus(e, controller.signal.aborted);
      status = mapped.status;
      errorMessage = mapped.message;
      if (status === 500) console.error(`[${pathname}]`, e);
      if (!res.writableEnded && status !== 499) json(res, { error: errorMessage }, status);
      else if (!res.writableEnded) res.destroy();
    } finally {
      req.off("aborted", onClose);
      logCall({
        endpoint: pathname,
        provider,
        model,
        status,
        ms: Date.now() - started,
        inputTokens: usage?.input_tokens,
        outputTokens: usage?.output_tokens,
        cacheReadTokens: usage?.cache_read_input_tokens,
        error: errorMessage,
      });
    }
  }

  async function handleProjectApi(
    method: string,
    pathname: string,
    url: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const started = Date.now();
    const supplied = headerString(req, "x-request-id");
    const requestId = supplied && REQUEST_ID_RE.test(supplied) ? supplied : randomUUID().replace(/-/g, "").slice(0, 16);
    res.setHeader("x-request-id", requestId);
    const match = router.match(method, pathname);
    if (match === null) return json(res, { error: "Not found" }, 404);
    if (match === "method") return json(res, { error: "Method not allowed" }, 405);

    const controller = new AbortController();
    if (match.opts.abortOnClose !== false) {
      res.on("close", () => {
        if (!res.writableEnded) controller.abort();
      });
    }
    let status = 200;
    let userId: string | undefined;
    try {
      const authed = await deps.auth.authenticate(req);
      if (!authed) throw new HttpError(401, "Your session has expired — sign in again.");
      userId = authed.user.id;
      if (match.opts.llm && !match.opts.unlimited) {
        const retryAfter = rateLimit(clientKey(req));
        if (retryAfter != null) {
          res.setHeader("retry-after", String(retryAfter));
          throw new HttpError(429, `Too many requests — wait ${retryAfter}s and try again.`);
        }
      }
      const svc: ServiceCtx = { store: deps.store.forUser(authed.user, authed.accessToken), user: authed.user, now, log, requestId };
      const ctx: RouteCtx = {
        req,
        params: match.params,
        query: url.searchParams,
        svc,
        signal: deps.shutdownSignal ? AbortSignal.any([controller.signal, deps.shutdownSignal]) : controller.signal,
        json: <T>() => readJsonBody<T>(req),
        raw: (max: number) => readRawBody(req, max),
      };
      const run = () => match.handler(ctx);
      const result = match.opts.llm ? await withSlot(run) : await run();
      if (res.writableEnded) return;
      if (result instanceof StreamResponse) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const emit = (event: unknown) => {
          if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
        };
        try {
          const stream = () => result.run(emit, ctx.signal);
          await (match.opts.llm ? withSlot(stream) : stream());
        } catch (e) {
          const mapped = errorStatus(e, controller.signal.aborted);
          status = mapped.status;
          if (status === 500) console.error(`[${requestId}] ${method} ${match.pattern}`, e);
          if (status !== 499) emit({ type: "error", message: mapped.message });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }
      if (result instanceof FileResponse) {
        const disposition = result.filename ? `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}` : "attachment";
        send(res, 200, result.body, result.contentType, {
          "cache-control": "private, no-store",
          "content-disposition": disposition,
          // Original uploads and imported metadata are untrusted, including HTML/XML/SVG.
          "content-security-policy": "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'",
        });
      } else if (result instanceof StatusResponse) {
        status = result.status;
        json(res, result.body, result.status, { "cache-control": "no-store" });
      } else {
        json(res, result, 200, { "cache-control": "no-store" });
      }
    } catch (e) {
      const mapped = errorStatus(e, controller.signal.aborted);
      status = mapped.status;
      if (status === 500) console.error(`[${requestId}] ${method} ${match.pattern}`, e);
      if (!res.writableEnded && status !== 499) json(res, { error: mapped.message, requestId }, status);
      else if (!res.writableEnded) res.destroy();
    } finally {
      log.info("http", {
        requestId,
        method,
        route: match.pattern,
        status,
        ms: Date.now() - started,
        user: userId ? userId.slice(0, 8) : undefined,
        projectId: match.params.pid,
        runId: match.params.runId,
      });
    }
  }

  return (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      send(res, 400, "Bad request", "text/plain");
      return;
    }
    let pathname = url.pathname;
    if (basePath && (pathname === basePath || pathname.startsWith(basePath + "/"))) {
      pathname = pathname.slice(basePath.length) || "/";
    }
    const method = req.method ?? "GET";

    if (pathname === "/api/health") return json(res, { ok: true });

    if (pathname.startsWith("/api/")) {
      if (!checkAuth(req)) return json(res, { error: "Unauthorized" }, 401);
      if (pathname === "/api/config") return json(res, clientConfig(!!deps.workerEnabled));
      if (pathname === "/api/providers") {
        if (method !== "GET") return json(res, { error: "Method not allowed" }, 405);
        return json(res, {
          providers: listProviders({
            includeLocalCli: localCliEnabled() && isLocalCliConnection(req.headers.host, req.socket.remoteAddress),
          }),
        });
      }
      const legacy = legacyRoutes[pathname];
      if (legacy) {
        if (method !== "POST") return json(res, { error: "Method not allowed" }, 405);
        if (legacy.llm) {
          const retryAfter = rateLimit(clientKey(req));
          if (retryAfter != null)
            return json(res, { error: `Too many requests — wait ${retryAfter}s and try again.` }, 429, {
              "retry-after": String(retryAfter),
            });
        }
        void handleLegacy(pathname, legacy, req, res);
        return;
      }
      void handleProjectApi(method, pathname, url, req, res);
      return;
    }

    if (method !== "GET" && method !== "HEAD") return json(res, { error: "Method not allowed" }, 405);
    if (pathname === "/docs" || pathname.startsWith("/docs/")) {
      void serveDocumentation(req, res, docs, pathname, basePath, url.search);
      return;
    }
    void serveStatic(pathname, res);
  };
}
