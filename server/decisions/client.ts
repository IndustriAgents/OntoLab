import { createHash } from "node:crypto";
import type { DecisionConnection, DecisionRunConfig } from "../../src/types/decision.ts";
import { executionSettings } from "../executionSettings.ts";

export type Question =
  | { type: "noul"; instructions: string; criteria: { false: string; true: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };

export type Answer = { type: "noul"; noul: number } | { type: "choice"; choice: string; probabilities: Record<string, number> };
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

async function request(
  connection: Profile,
  state: string,
  questions: Record<string, Question>,
  signal: AbortSignal,
): Promise<{ answers: Record<string, Answer>; inputTokens?: number }> {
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
    await response.body?.cancel();
    throw new Error(`The decision endpoint returned HTTP ${response.status}.`);
  }
  const body = await response.json();
  const actual = body?.routing?.model ?? body?.model;
  if (typeof actual !== "string" || modelName(actual) !== modelName(connection.model))
    throw new Error("The decision endpoint reported a different model.");
  if (
    body.usage?.truncated ||
    body.usage?.state_tokens_dropped > 0 ||
    body.usage?.truncated_questions?.length ||
    Object.keys(body.usage?.options ?? {}).length
  )
    throw new DecisionInputCoverageError("The decision endpoint truncated evidence or answer options.");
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
  const tokens = body.usage?.input_tokens;
  return { answers, inputTokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined };
}

export class DecisionInputCoverageError extends Error {}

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

export function decide(config: DecisionRunConfig, state: string, questions: Record<string, Question>, signal: AbortSignal) {
  const connection = profile();
  if (connection.connectionId !== config.connectionId) throw new Error("The decision connection changed. Start a new extraction plan.");
  return request(connection, state, questions, signal);
}
