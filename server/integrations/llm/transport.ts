import { executionSettings } from "../../executionSettings.ts";
import { HttpError } from "../../http.ts";
import { ProviderError } from "./errors.ts";

/* ───────────────────────── shared fetch helpers ───────────────────────── */

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  signal?: AbortSignal;
  label: string;
}

/**
 * POST JSON with a wall-clock timeout and bounded retries on transient failures.
 * Provider error bodies are logged server-side but never echoed verbatim to the
 * client (they can carry key fragments and internal detail).
 */
export async function postJson(url: string, body: unknown, headers: Record<string, string>, opts: FetchOptions): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? executionSettings().timeoutMs;
  const maxAttempts = (opts.retries ?? 2) + 1;
  let lastErr: Error | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).slice(0, 1000);
        console.error(`[${opts.label}] ${res.status} ${text}`);
        const retryable = RETRY_STATUS.has(res.status);
        const err = new ProviderError(providerMessage(res.status, opts.label), res.status, retryable);
        if (!retryable || attempt === maxAttempts) throw err;
        lastErr = err;
      } else {
        return await res.json();
      }
    } catch (e) {
      if (e instanceof ProviderError) {
        if (!e.retryable || attempt === maxAttempts) throw e;
        lastErr = e;
      } else if (opts.signal?.aborted) {
        throw new HttpError(499, "Request cancelled.");
      } else if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
        const err = new ProviderError(
          `${opts.label} timed out after ${Math.round(timeoutMs / 1000)}s. Try a smaller document set or a faster model.`,
          504,
          false,
        );
        throw err;
      } else {
        const err = new ProviderError(`Could not reach ${opts.label}.`, 502, true);
        if (attempt === maxAttempts) throw err;
        lastErr = err;
      }
    }
    await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5)));
  }
  throw lastErr ?? new ProviderError(`${opts.label} failed.`, 502, false);
}

function providerMessage(status: number, label: string): string {
  if (status === 401 || status === 403) return `${label} rejected the server's API key.`;
  if (status === 404) return `${label} does not recognise that model.`;
  if (status === 413) return `The request is too large for ${label}. Remove a document or split the run.`;
  if (status === 429) return `${label} is rate-limiting this key. Wait a moment and try again.`;
  if (status >= 500) return `${label} is having trouble (${status}). Try again shortly.`;
  return `${label} rejected the request (${status}).`;
}

/** Parse JSON emitted by a model, with a clear error when it is cut off. */
export function parseModelJson(text: string, label: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ProviderError(`${label} returned malformed JSON (likely truncated). Try a smaller document set.`, 502, false);
  }
}
