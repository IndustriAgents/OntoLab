import type http from "node:http";
import type { ServiceCtx } from "../services/context.ts";

export interface RouteCtx {
  req: http.IncomingMessage;
  params: Record<string, string>;
  query: URLSearchParams;
  svc: ServiceCtx;
  signal: AbortSignal;
  json<T = Record<string, unknown>>(): Promise<T>;
  raw(max: number): Promise<Buffer>;
}
