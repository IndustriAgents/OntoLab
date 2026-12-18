import { createHash } from "node:crypto";
import { getEncoding } from "js-tiktoken";
import type { DecisionConnection, DecisionRunConfig } from "../../src/types/decision.ts";
import { executionSettings } from "../executionSettings.ts";

export type Question =
  | { type: "noul"; instructions: string; criteria: { false: string; true: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };

export type Answer = { type: "noul"; noul: number } | { type: "choice"; choice: string; probabilities: Record<string, number> };
export interface DecisionBatchTrace {
  questions: Record<string, Question>;
  answers: Record<string, Answer>;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
}
type DecisionUsage = Pick<DecisionBatchTrace, "inputTokens" | "outputTokens">;
type Profile = { url: string; model: string; key?: string; connectionId: string };
const PROBE = {
  connected: {
    type: "noul",
    instructions: "Does the state contain the word ready?",
    criteria: { false: "The word ready is absent.", true: "The word ready is present." },
  },
} satisfies Record<string, Question>;

function profile(): Profile {
  const url = new URL(process.env.DECISION_BASE_URL || "http://127.0.0.1:11434");
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
  )
    throw new Error("Use an HTTPS decision endpoint or an HTTP loopback endpoint.");
  const model = process.env.DECISION_MODEL?.trim() || "nimble";
  const key = process.env.DECISION_API_KEY?.trim() || undefined;
  const base = url.href.replace(/\/+$/, "");
  return {
    url: base,
    model,
    key,
    connectionId: createHash("sha256")
      .update(JSON.stringify([base, model]))
      .digest("hex"),
  };
}

function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

const modelName = (name: string) => name.replace(/:latest$/, "");
const contextError =
  /context (?:size|length|window|limit)|(?:prompt|input) (?:is )?too (?:large|long)|too many (?:input )?tokens|kv cache/iu;
const reportedTokens = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

async function errorDetail(response: Response) {
  // Error bodies are provider-controlled. Only read enough to classify a capacity error.
  const reader = response.body?.getReader();
  if (!reader) return "";
  const bytes = await reader.read();
  void reader.cancel().catch(() => {});
  return new TextDecoder().decode(bytes.value?.subarray(0, 4096));
}

async function request(
  connection: Profile,
  state: string,
  questions: Record<string, Question>,
  signal: AbortSignal,
): Promise<{ answers: Record<string, Answer> } & DecisionUsage> {
  const response = await fetch(connection.url + "/v1/systemone", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(connection.key ? { Authorization: "Bearer " + connection.key } : {}),
    },
    body: JSON.stringify({ model: connection.model, state, questions }),
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    const detail = await errorDetail(response);
    if (response.status === 413 || ([400, 422, 500, 503].includes(response.status) && contextError.test(detail)))
      throw new DecisionInputCoverageError("The decision endpoint exceeded its input capacity.");
    throw new Error(`The decision endpoint returned HTTP ${response.status}.`);
  }
  const body = await response.json();
  const actual = body?.routing?.model ?? body?.model;
  if (typeof actual !== "string" || modelName(actual) !== modelName(connection.model))
    throw new Error("The decision endpoint reported a different model.");
  const usage = {
    inputTokens: reportedTokens(body.usage?.input_tokens),
    outputTokens: reportedTokens(body.usage?.output_tokens),
  };
  if (
    body.usage?.truncated ||
    body.usage?.state_tokens_dropped > 0 ||
    body.usage?.truncated_questions?.length ||
    Object.keys(body.usage?.options ?? {}).length
  )
    throw new DecisionInputCoverageError("The decision endpoint truncated evidence or answer options.", usage);
  const raw = body?.answers;
  if (!raw || typeof raw !== "object" || Object.keys(raw).length !== Object.keys(questions).length)
    throw new Error("The decision endpoint returned an incomplete batch.");
  const answers: Record<string, Answer> = {};
  for (const [id, question] of Object.entries(questions)) {
    const answer = raw[id];
    if (answer?.type === "noul" && question.type === "noul" && probability(answer.noul)) {
      answers[id] = { type: "noul", noul: answer.noul };
    } else if (answer?.type === "choice" && question.type === "choice" && Object.hasOwn(question.criteria, answer.choice)) {
      const weights = Object.keys(question.criteria).map((key) => answer.probabilities?.[key]);
      if (
        !weights.every(probability) ||
        Math.abs(weights.reduce((a, b) => a + b, 0) - 1) > 0.02 ||
        weights.some((weight) => weight > answer.probabilities[answer.choice])
      )
        throw new Error("The decision endpoint returned invalid choice probabilities.");
      answers[id] = { type: "choice", choice: answer.choice, probabilities: answer.probabilities };
    } else throw new Error("The decision endpoint returned an invalid answer.");
  }
  return { answers, ...usage };
}

export class DecisionInputCoverageError extends Error {
  constructor(
    message: string,
    readonly usage: DecisionUsage = {},
  ) {
    super(message);
  }
}

let probe: { id: string; key?: string; until: number; work: Promise<DecisionConnection> } | undefined;

export async function decisionConnection(refresh = false): Promise<DecisionConnection & { connectionId?: string }> {
  let connection: Profile;
  try {
    connection = profile();
  } catch {
    return {
      available: false,
      model: process.env.DECISION_MODEL ?? "",
      apiKeyConfigured: !!process.env.DECISION_API_KEY,
      message: "Invalid decision endpoint configuration.",
    };
  }
  if (refresh || probe?.id !== connection.connectionId || probe.key !== connection.key || probe.until <= Date.now()) {
    const status = { model: connection.model, apiKeyConfigured: !!connection.key };
    const work = request(connection, "ready", PROBE, AbortSignal.timeout(Math.min(45_000, executionSettings().timeoutMs)))
      .then(() => ({ ...status, available: true }))
      .catch(() => ({ ...status, available: false, message: "The configured decision model did not respond to a System One check." }));
    probe = { id: connection.connectionId, key: connection.key, until: Date.now() + 20000, work };
  }
  return { ...(await probe.work), connectionId: connection.connectionId };
}

export function decide(
  config: Pick<DecisionRunConfig, "connectionId">,
  state: string,
  questions: Record<string, Question>,
  signal: AbortSignal,
) {
  const connection = profile();
  if (connection.connectionId !== config.connectionId) throw new Error("The decision connection changed. Start a new extraction plan.");
  return request(connection, state, questions, signal);
}

const EXPANDED_TOKEN_BUDGET = 6400;
const MAX_CAPACITY_RETRIES = 4;
let encoder: ReturnType<typeof getEncoding> | undefined;

export async function decideInBatches(
  config: Pick<DecisionRunConfig, "connectionId">,
  state: string,
  questions: Record<string, Question>,
  signal: AbortSignal,
) {
  const entries = Object.entries(questions);
  const answers: Record<string, Answer> = {};
  const trace: DecisionBatchTrace[] = [];
  if (!entries.length) return { answers, trace };
  const tokens = (text: string) => (encoder ??= getEncoding("cl100k_base")).encode(text, [], []).length;
  const passageTokens = tokens(state);
  // Some decision runtimes score each option against its own copy of the input.
  // The token estimate reserves space for the endpoint's prompt and result; it is not usage.
  const batches: (typeof entries)[] = [];
  let batch: typeof entries = [];
  let size = 0;
  for (const entry of entries) {
    const question = entry[1];
    const weight = Object.keys(question.criteria).length * (passageTokens + tokens(JSON.stringify(question)) + 96);
    if (batch.length && size + weight > EXPANDED_TOKEN_BUDGET) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(entry);
    size += weight;
  }
  if (batch.length) batches.push(batch);
  let retries = MAX_CAPACITY_RETRIES;
  const results = batches.map(() => [] as DecisionBatchTrace[]);
  async function run(entries: (typeof batches)[number], log: DecisionBatchTrace[]): Promise<void> {
    if (signal.aborted) return;
    const batch = Object.fromEntries(entries);
    try {
      const response = await scheduledDecision(() => decide(config, state, batch, signal), signal);
      log.push({ questions: batch, ...response });
    } catch (error) {
      if (signal.aborted) {
        log.push({ questions: batch, answers: {}, error: "The decision assessment timed out." });
        return;
      }
      if (!(error instanceof DecisionInputCoverageError)) throw error;
      log.push({ questions: batch, answers: {}, error: error.message, ...error.usage });
      if (entries.length > 1 && retries > 0) {
        retries--;
        const middle = Math.ceil(entries.length / 2);
        await run(entries.slice(0, middle), log);
        await run(entries.slice(middle), log);
      }
    }
  }
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && !signal.aborted && next < batches.length) {
      const i = next++;
      try {
        await run(batches[i], results[i]);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  }
  const done = await Promise.allSettled(Array.from({ length: Math.min(decisionConcurrency(), batches.length) }, worker));
  for (const item of done) if (item.status === "rejected") throw item.reason;
  for (const item of results.flat()) {
    trace.push(item);
    Object.assign(answers, item.answers);
  }
  return { answers, trace };
}

// One queue per server process. Keep the existing serial behavior unless explicitly enabled.
function decisionConcurrency() {
  const value = Number(process.env.ONTOLAB_DECISION_CONCURRENCY);
  return Number.isInteger(value) && value >= 1 ? Math.min(value, 8) : 1;
}
let active = 0;
const waiting = new Set<() => void>();
export async function scheduledDecision<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  if (!process.env.ONTOLAB_DECISION_CONCURRENCY) return work();
  if (active >= decisionConcurrency()) {
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        waiting.delete(resume);
        reject(signal.reason);
      };
      const resume = () => {
        waiting.delete(resume);
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      waiting.add(resume);
      signal.addEventListener("abort", cancel, { once: true });
    });
  } else active++;
  try {
    signal.throwIfAborted();
    return await work();
  } finally {
    const next = waiting.values().next().value;
    if (next) next();
    else active--;
  }
}
