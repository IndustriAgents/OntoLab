import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import type { TBoxModel, TBoxProperty } from "../../../shared/contracts/tbox.ts";
import type { ExtractDoc } from "../../../shared/contracts/abox.ts";
import { localName } from "../../../shared/ontology/iri.ts";
import { executionSettings } from "../../executionSettings.ts";
import { HttpError } from "../../http.ts";
import { conformAbox } from "./validation.ts";
import { sourceMention } from "./sourceRelations.ts";
import type { ExtractResponse } from "./extract.ts";

export const AUTORE_MODEL = "autore-redocred-rhf";
export function rejectArchivedExtraction(body: Record<string, unknown>) {
  if (["decisionBankId", "decisionEnabled", "decision", "discoverTerms", "adaptive", "directRecord", "propertyFirst"].some((k) => body[k]))
    throw new HttpError(400, "This extraction workflow was archived. Choose Direct LLM, Three-step LLM or AutoRE.");
}

export function extractionEngine(input: unknown) {
  if (input === undefined || input === "direct") return "direct" as const;
  if (input === "rhf") return "rhf" as const;
  if (input === "autore") return "autore" as const;
  throw new HttpError(400, "Choose Direct LLM, Three-step LLM or AutoRE.");
}

function endpoint() {
  const url = process.env.ONTOLAB_AUTORE_URL;
  if (!url || !process.env.ONTOLAB_AUTORE_DIR)
    throw new HttpError(
      409,
      "AutoRE requires ONTOLAB_AUTORE_URL and ONTOLAB_AUTORE_DIR on the server. Configure AutoRE or choose Direct LLM.",
    );
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/?$/.test(url))
    throw new HttpError(409, "Use a loopback HTTP address and port for AutoRE.");
  return url.replace(/\/$/, "");
}

type Relation = { property: TBoxProperty; description: string };
const normalized = (name: string) => name.toLowerCase().replace(/[\s_-]/g, "");

export async function autoREPlan(tbox: TBoxModel) {
  const url = endpoint();
  const dir = join(process.env.ONTOLAB_AUTORE_DIR!, "data", "relations_desc");
  async function load(name: string): Promise<Record<string, string>> {
    try {
      const data = JSON.parse(await readFile(join(dir, name), "utf8"));
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        !Object.keys(data).length ||
        Object.values(data).some((v) => typeof v !== "string" || !v.trim())
      )
        throw Error();
      return data;
    } catch {
      throw new HttpError(409, "Cannot load the AutoRE relation catalogue. Check ONTOLAB_AUTORE_DIR.");
    }
  }
  const descriptions = await load("relation_description_redocred.json");
  const pids = await load("relation_pid_name.json");
  const names = new Map(Object.keys(descriptions).map((name) => [normalized(name), name]));
  const classes = new Set(tbox.classes.map((c) => c.uri));
  const relations = new Map<string, Relation>();
  for (const p of [...tbox.objectProps, ...tbox.dataProps]) {
    const key = localName(p.uri);
    const candidates = new Set(
      [key, p.label]
        .filter((s): s is string => !!s)
        .map((s) => (/^P\d+$/.test(s) ? pids[s] : names.get(normalized(s))))
        .filter(Boolean),
    );
    const [name] = candidates;
    if (!name || candidates.size !== 1 || !Object.hasOwn(descriptions, name) || relations.has(name))
      throw new HttpError(422, `AutoRE needs an unambiguous Re-DocRED ID or name for ${key}. Choose Direct LLM for custom properties.`);
    if (p.domain.length !== 1 || !classes.has(p.domain[0]) || p.range.length !== 1 || (p.kind === "object" && !classes.has(p.range[0])))
      throw new HttpError(422, `AutoRE requires a single declared domain and range for ${key}. Choose Direct LLM for other schemas.`);
    relations.set(name, { property: p, description: descriptions[name] });
  }
  if (!relations.size)
    throw new HttpError(422, "AutoRE requires at least one supported property. Choose Direct LLM for a class-only ontology.");
  return { url, relations };
}

// The fact adapter prints a Python list of three quoted strings per line.
// Parse only that grammar. Model output must never be evaluated.
export function parseAutoREFact(line: string) {
  const parts: string[] = [];
  const quoted = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*/;
  let rest = line.trim();
  if (!rest.startsWith("[")) return;
  rest = rest.slice(1);
  for (const sep of [",", ",", "]"]) {
    const match = quoted.exec(rest);
    if (!match) return;
    const value = (match[1] ?? match[2]).replace(/\\(['"\\])/g, "$1").trim();
    if (!value || rest[match[0].length] !== sep) return;
    parts.push(value);
    rest = rest.slice(match[0].length + 1);
  }
  if (!rest) return parts;
}

export async function extractAutoRE(tbox: TBoxModel, docs: ExtractDoc[], signal?: AbortSignal): Promise<ExtractResponse> {
  if (!docs.length || docs.some((d) => d.asVision || !d.text.trim()))
    throw new HttpError(422, "AutoRE requires parsed text. Choose Direct LLM for vision.");
  const { url, relations } = await autoREPlan(tbox);
  // All adapter passes for this passage must finish inside the run lease.
  const deadline = AbortSignal.timeout(executionSettings().timeoutMs);
  const overall = signal ? AbortSignal.any([signal, deadline]) : deadline;
  async function request(path: string, body?: object) {
    try {
      const response = await fetch(url + path, {
        redirect: "error",
        signal: body ? overall : AbortSignal.any([overall, AbortSignal.timeout(10000)]),
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw Error();
      return await response.json();
    } catch {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new HttpError(504, "AutoRE reached the step timeout. Use smaller passages or increase the timeout.");
      throw new HttpError(502, "AutoRE could not complete the request. Check the local llama.cpp server and passage size.");
    }
  }
  const adapters = await request("/lora-adapters");
  if (
    !Array.isArray(adapters) ||
    adapters.length !== 3 ||
    !["relation", "subject", "fact"].every(
      (name, i) => adapters[i]?.id === i && typeof adapters[i].path === "string" && basename(adapters[i].path) === name + ".gguf",
    )
  )
    throw new HttpError(409, "Load the AutoRE relation, subject and fact adapters in that order.");
  const usage = { input_tokens: 0, output_tokens: 0 };
  let calls = 0,
    dropped = 0;
  async function generate(stage: number, prompt: string) {
    try {
      const result = await request("/completion", {
        prompt: "[INST] " + prompt + " [/INST]",
        n_predict: 1024,
        temperature: 0.95,
        top_p: 0.6,
        top_k: 50,
        repeat_penalty: 1,
        min_p: 0,
        seed: 42,
        cache_prompt: true,
        lora: [{ id: stage, scale: 1 }],
      });
      if (
        typeof result?.content !== "string" ||
        ![result.tokens_evaluated, result.tokens_predicted].every((n) => Number.isSafeInteger(n) && n >= 0)
      )
        throw new HttpError(502, "Invalid AutoRE response or missing token counts.");
      calls++;
      usage.input_tokens += result.tokens_evaluated;
      usage.output_tokens += result.tokens_predicted;
      if (result?.truncated || result?.stop_type === "limit" || result?.stopped_limit)
        throw new HttpError(422, "AutoRE truncated the passage or response. Split the source into smaller chunks.");

      return [
        ...new Set(
          result.content
            .split(/\r?\n/)
            .map((s: string) => s.trim())
            .filter(Boolean) as string[],
        ),
      ];
    } catch (error) {
      if (error instanceof Error) Object.assign(error, { usage });
      throw error;
    }
  }
  const nodes = new Map<
    string,
    { id: string; label: string; classUri: string; sourceEvidence: string; objectProperties: object[]; dataProperties: object[] }
  >();
  function node(label: string, classUri: string) {
    const id =
      "ar-" +
      createHash("sha256")
        .update(JSON.stringify([classUri, label]))
        .digest("hex")
        .slice(0, 20);
    const existing = nodes.get(id);
    if (existing) return existing;
    const n = { id, classUri, label, sourceEvidence: label, objectProperties: [] as object[], dataProperties: [] as object[] };
    nodes.set(id, n);
    return n;
  }
  const seen = new Set<string>();
  for (const doc of docs) {
    const text = doc.text.replace(/\n\n/g, " ");
    const selected = await generate(0, `Given a passage: "${text}"\nList any underlying relations.`);
    for (const name of selected) {
      const rel = relations.get(name);
      if (!rel) continue;
      const { property: p, description } = rel;
      const subjects = await generate(
        1,
        `Given a relation "${name}", and its description: "${description}" and a passage: "${text}", list entities that can be identified as suitable subjects for the relation.`,
      );
      for (const subject of subjects) {
        const h = sourceMention(subject, doc.text);
        if (!h) {
          dropped++;
          continue;
        }
        const facts = await generate(
          2,
          `Given relation "${name}" and relation description: "${description}".\nProvided a passage: "${text}"\nList all triplet facts that take "${name}" as the relation and "${subject}" as the subject.`,
        );
        for (const line of facts) {
          const triple = parseAutoREFact(line);
          const t = triple && sourceMention(triple[2], doc.text);
          if (!triple || !t || triple[1] !== name || sourceMention(triple[0], doc.text) !== h) {
            dropped++;
            continue;
          }
          const key = JSON.stringify([h, p.uri, t]);
          if (seen.has(key)) continue;
          seen.add(key);
          const from = node(h, p.domain[0]);
          // Keep the source span as review context, never claim entailment.
          const left = doc.text.indexOf(h),
            right = doc.text.indexOf(t);
          const span = doc.text.slice(Math.min(left, right), Math.max(left + h.length, right + t.length));
          const quote = span.length <= 2000 ? span : undefined;
          if (p.kind === "data") from.dataProperties.push({ propUri: p.uri, value: t, datatype: p.range[0], quote });
          else from.objectProperties.push({ propUri: p.uri, targetId: node(t, p.range[0]).id, quote });
        }
      }
    }
  }
  const result = conformAbox([...nodes.values()], tbox);
  result.notes.push(
    `AutoRE used ${calls} calls and discarded ${dropped} invalid or unlocated entries. Review all links and inferred types. Source spans only locate mentions.`,
  );
  return { ...result, usage };
}
