import { extractRHF, RHF_VERSION } from "../extraction/rhf.ts";
import { autoREPlan, AUTORE_MODEL, extractAutoRE, extractionEngine } from "../extraction/autore.ts";
import { compactExtraction } from "../../cli/extractionContext.ts";
import { executionSettings, withExecutionSettings } from "../../executionSettings.ts";
import { isCliProvider } from "../../cli/catalog.ts";
import { projectForBuild, requirementsHistory, projectRequirements } from "../../../shared/domain/requirementsVersions.ts";
import { saveRequirements } from "../ontology/requirements.ts";
import { ConflictError } from "../../store/types.ts";
import type { CorpusRunContext } from "../../../shared/contracts/corpus.ts";
import {
  documentOrigins,
  normalizeCorpusLiterals,
  respectCorpusEdits,
  suppressFacts,
  corpusFactKey,
  preserveCorpusDecisions,
} from "../../../shared/domain/corpusGraph.ts";
import { withGenerationBudget } from "../../ml/generationBudget.ts";
import { validateCliReasoning } from "../../cli/catalog.ts";
import { defaultOutputTokens } from "../../../shared/domain/generationLimits.ts";
import { NO_EMBEDDING, validateTokenSettings } from "../documents/tokenChunking.ts";
// Runs: a persisted state machine advanced in bounded steps — by the open
// browser tab (one request per advance) or by the background worker.
//
//   queued → running → awaiting_answers | ready_for_review | failed | cancelled
//
// Two kinds share the machinery (leases, checkpoints, retry, resume, cost):
//   extraction — fills the A-Box from documents against a committed T-Box;
//   induction  — builds a T-Box draft from the documents (services/induction.ts).
//
// Steps run in stages; a stage starts when every earlier stage is done, and
// steps inside a parallel stage (summaries, chunks, induction clusters) may run
// concurrently. Extraction stages:
//   1 chunk     direct LLM, three-step LLM or AutoRE per text chunk, or direct LLM for vision
//   2 qa        optional interactive clarification rounds for direct LLM
//   9 finalize  merge into the base revision's A-Box (incremental) → draft
//
// Exactly-once results come from a per-run lease (atomic, expiring) and
// checkpoint insert-if-absent on (runId, key): a step repeated after a crash may
// cost tokens twice but commits once.

import { createHash } from "node:crypto";
import type { ABoxResult, PendingFact } from "../../../shared/contracts/abox.ts";
import type {
  DocumentChunk,
  ExtractionRun,
  JobCheckpoint,
  TermProposal,
  Project,
  ProjectDocument,
  RevisionWithContent,
  RunKind,
  RunMode,
  RunConfig,
  RunOptions,
  RunStep,
  RunStepKind,
  RunView,
  UnmatchedTerm,
} from "../../../shared/contracts/project.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { mergeAboxes, findPossibleDuplicates } from "../../../shared/ontology/aboxMerge.ts";
import { autoReview, listFacts } from "../../../shared/ontology/factReview.ts";
import { validateABox } from "../../../shared/ontology/aboxValidator.ts";
import { HttpError } from "../../http.ts";
import { ProviderError, TruncatedOutputError, resolveModel } from "../../integrations/llm/index.ts";
import { extractABox, refineABox, type CallContext } from "../extraction/extract.ts";
import { renderTBox } from "../extraction/prompts.ts";
import {
  FACT_ACCEPT_THRESHOLD,
  LEASE_TTL_MS,
  MAX_ACTIVE_STEPS,
  NLI_BACKEND,
  nliReviewThreshold,
  PARALLEL_STEPS,
  PROMPT_STYLE,
  RELEVANCE_THRESHOLD,
  SCHEMA_RETRIEVAL_MIN_TERMS,
  SCHEMA_TOP_K,
} from "../../config.ts";
import { getEmbedder, type Embedder } from "../../ml/embeddings.ts";
import { iso, newId, type ServiceCtx } from "../../services/context.ts";
import { requireProject, touchProject } from "../projects/projects.ts";
import { createRevision, currentRevision, requireRevision } from "../revisions/revisions.ts";
import { locateQuote, resolveEvidence } from "../evidence/evidence.ts";
import { tboxOf, tboxHash } from "../ontology/ontology.ts";
import { costUsd, priceOf, round4, tokensOf } from "./pricing.ts";
import { assessChanges } from "../../../shared/domain/knowledge/assessment.ts";
import { availableSources } from "../extraction/grounding.ts";
import { classifyProposals, groupProposals, linkPending, pendingFromUnmatched } from "../review/proposals.ts";
import * as induction from "../induction/induction.ts";
import * as alignmentJobs from "../alignment/alignmentRuns.ts";
import { snapshotRunInputs } from "../answers/research.ts";

const ACTIVE = new Set(["queued", "running", "awaiting_answers"]);
const TERMINAL = new Set(["ready_for_review", "failed", "cancelled"]);
/** Interactive Q&A reads the documents whole; cap what one round may send. */
const QA_DOC_CHARS = Number(process.env.QA_DOC_CHARS) || 200_000;
const MAX_QA_ROUNDS = 8;
/** Bump when prompts or schemas change, so cached results from older prompts are not reused. */
export const PROMPT_VERSION = "direct-autore-v1";

/* ───────────────────────── stages ───────────────────────── */

const STAGE: Record<RunStepKind, number> = {
  alignment_retrieve: 0,
  alignment_verify: 1,
  summary: 0,
  chunk: 1,
  decision: 1,
  decision_fallback: 2,
  decision_coverage: 2,
  vision: 1,
  terms: 1,
  qa: 2,
  merge: 2,
  relations: 3,
  ground: 3,
  resolve: 4,
  axioms: 4,
  reuse: 4,
  verify: 5,
  pitfalls: 5,
  finalize: 9,
};
const PARALLEL = new Set<RunStepKind>(["summary", "chunk", "vision", "terms", "relations"]);
const EXTRACTION_KINDS = new Set<RunStepKind>(["chunk", "vision"]);
const QA_STAGE = 2;

/* ───────────────────────── deployment-wide step limiter ───────────────────────── */

let activeSteps = 0;

/** Exposed for tests. */
export function resetStepLimiter(): void {
  activeSteps = 0;
}

/* ───────────────────────── views ───────────────────────── */

function stepsDone(cps: JobCheckpoint[]): Set<string> {
  return new Set(cps.map((c) => c.key));
}

const kindOf = (run: ExtractionRun): RunKind => run.kind ?? "extraction";

/** The steps that may run now: the earliest unfinished stage (up to `max` of them when it is parallel). */
export function nextSteps(run: ExtractionRun, done: Set<string>, max = 1): RunStep[] {
  const pending = run.steps.filter((s) => s.kind !== "finalize" && !done.has(s.key));
  const firstStage = pending.length ? Math.min(...pending.map((s) => STAGE[s.kind])) : Infinity;
  // Clarification rounds sit between extraction and post-processing.
  if (kindOf(run) === "extraction" && run.mode === "interactive" && !run.qaDone && firstStage > QA_STAGE) {
    const key = `qa:${run.qaRound}`;
    // a round that finished with questions waits for the answers
    return done.has(key) ? [] : [{ key, kind: "qa", label: `Clarification round ${run.qaRound}` }];
  }
  if (firstStage === Infinity) {
    const fin = run.steps.find((s) => s.kind === "finalize");
    return fin ? [fin] : [];
  }
  const stage = pending.filter((s) => STAGE[s.kind] === firstStage);
  return PARALLEL.has(stage[0].kind) ? stage.slice(0, Math.max(1, max)) : stage.slice(0, 1);
}

export function nextStep(run: ExtractionRun, done: Set<string>): RunStep | null {
  return nextSteps(run, done, 1)[0] ?? null;
}

export function toView(run: ExtractionRun, cps: JobCheckpoint[], now: Date): RunView {
  const leaseLive = !!run.lease && new Date(run.lease.expiresAt) > now;
  return {
    ...run,
    completedStepKeys: cps.map((c) => c.key),
    resumable: (run.status === "running" || run.status === "queued") && !leaseLive,
    nextStep: ACTIVE.has(run.status) ? nextStep(run, stepsDone(cps)) : null,
  };
}

export async function requireRun(ctx: ServiceCtx, projectId: string, id: string): Promise<ExtractionRun> {
  const run = await ctx.store.runs.get(projectId, id).catch(() => null);
  if (!run) throw new HttpError(404, "Run not found.");
  return run;
}

export async function getRunView(ctx: ServiceCtx, projectId: string, id: string): Promise<RunView> {
  const run = await requireRun(ctx, projectId, id);
  return toView(run, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
}

export async function listRuns(ctx: ServiceCtx, projectId: string): Promise<RunView[]> {
  await requireProject(ctx, projectId);
  const runs = await ctx.store.runs.list(projectId);
  const now = ctx.now();
  return Promise.all(runs.map(async (r) => toView(r, ACTIVE.has(r.status) ? await ctx.store.runs.checkpoints(projectId, r.id) : [], now)));
}

/* ───────────────────────── models for a project ───────────────────────── */

export function embedderFor(project: Project): Embedder | null {
  return getEmbedder({ backend: project.settings.models?.embeddings });
}

/** Persisted per-document choices win over later project defaults. */
function selectedTokenSettings(docs: ProjectDocument[], provider: string, model: string, checkEmbedding: boolean) {
  const records = docs.flatMap((doc) =>
    doc.preprocessing?.settings.unit === "tokens"
      ? [
          validateTokenSettings(
            checkEmbedding ? doc.preprocessing.settings.tokens! : { ...doc.preprocessing.settings.tokens!, embedding: NO_EMBEDDING },
          ),
        ]
      : [],
  );
  if (!records.length) return undefined;
  const first = records[0];
  for (const r of records) {
    if (r.generation.provider !== provider || r.generation.model !== model)
      throw new HttpError(
        409,
        "Generation model differs from the chunking configuration. Select the saved generation model or preview and save chunks with the new model.",
      );
    if (checkEmbedding && r.embedding.profile !== first.embedding.profile)
      throw new HttpError(
        409,
        "Selected documents use different embedding models. Configure the same embedding model for all inputs before running.",
      );
  }
  return {
    embedding: { ...first.embedding, maxTokens: Math.min(...records.map((r) => r.embedding.maxTokens)) },
    generation: {
      ...first.generation,
      contextTokens: Math.min(...records.map((r) => r.generation.contextTokens)),
      outputTokens: Math.min(...records.map((r) => r.generation.outputTokens)),
    },
  };
}
function configuredEmbedder(project: Project, tokens: RunOptions["tokenization"]) {
  return tokens?.embedding.profile === "off"
    ? null
    : tokens
      ? getEmbedder({ profile: tokens.embedding.profile, maxTokens: tokens.embedding.maxTokens })
      : embedderFor(project);
}

/* ───────────────────────── creation ───────────────────────── */

export interface CreateRunInput {
  id?: string;
  corpus?: CorpusRunContext;
  baseRevisionId?: string | null;
  sourceRunId?: string;
  kind?: RunKind;
  documentIds: string[];
  mode: RunMode;
  provider: string;
  model: string;
  /** PDFs to send as images (vision-capable providers only) */
  vision?: string[];
  options?: Partial<RunOptions>;
}

function defaultOptions(project: Project, input: Partial<RunOptions> | undefined, kind: RunKind): RunOptions {
  const extraction = kind === "extraction";
  return {
    incremental: input?.incremental ?? true,
    reuseCache: input?.reuseCache !== false,
    ...(extraction ? { engine: extractionEngine(input?.engine) } : {}),
    relevanceScreen: false,
    resolveEntities: false,
    verifyEvidence: !extraction && (input?.verifyEvidence ?? true) && project.settings.models?.nli !== "off",
    grounding: extraction ? [] : availableSources(input?.grounding ?? project.settings.grounding ?? []),
    ...(input?.engine !== "autore" && input?.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(input?.engine !== "autore" && (input?.promptStyle === "code" || input?.promptStyle === "tree")
      ? { promptStyle: input.promptStyle }
      : {}),
    schemaRetrieval: "off",
    ...(typeof input?.cqGuided === "boolean" ? { cqGuided: input.cqGuided } : {}),
    ...(typeof input?.inductionAxioms === "boolean" ? { inductionAxioms: input.inductionAxioms } : {}),
    ...(typeof input?.repair === "boolean" ? { repair: input.repair } : {}),
    ...(typeof input?.strictGrounding === "boolean" ? { strictGrounding: input.strictGrounding } : {}),
    evidenceGate: extraction ? "flag" : input?.evidenceGate,
    ...(Array.isArray(input?.onlyChunks) && input.onlyChunks.length
      ? { onlyChunks: [...new Set(input.onlyChunks.filter((c) => typeof c === "string"))].slice(0, 5000) }
      : {}),
  };
}

/** The settings a run's output depends on, resolved against the deployment defaults. */
export function runConfigFor(project: Project, options: RunOptions, embedder: Embedder | null, promptVersion = PROMPT_VERSION): RunConfig {
  if (options.engine)
    return {
      engine: options.engine,
      promptVersion,
      promptStyle: options.promptStyle ?? PROMPT_STYLE,
      schemaRetrieval: "off",
      embedder: null,
      nli: "off",
      evidenceGate: "flag",
    };
  return {
    promptVersion,
    promptStyle: options.promptStyle ?? PROMPT_STYLE,
    schemaRetrieval: options.schemaRetrieval ?? "auto",
    schemaTopK: options.schemaTopK ?? SCHEMA_TOP_K,
    schemaMinTerms: SCHEMA_RETRIEVAL_MIN_TERMS,
    relevanceThreshold: RELEVANCE_THRESHOLD,
    nliReviewThreshold: nliReviewThreshold(project.settings.models?.nli ?? NLI_BACKEND),
    embedder: embedder?.id ?? null,
    nli: project.settings.models?.nli ?? NLI_BACKEND,
    evidenceGate: options.evidenceGate ?? "auto-accept",
    acceptAt: FACT_ACCEPT_THRESHOLD,
  };
}

/** The part of a run's options that changes what one chunk's extraction returns (keeps cached results apart). */
function extractionVariant(options: RunOptions | undefined) {
  return [
    options?.engine === "rhf" ? RHF_VERSION : (options?.engine ?? "direct"),
    options?.promptStyle ?? PROMPT_STYLE,
    options?.reasoningEffort ?? "",
  ].join("/");
}

async function prepareRun(ctx: ServiceCtx, project: Project, kind: RunKind, input: CreateRunInput, base: RevisionWithContent | null) {
  const engine = kind === "extraction" ? extractionEngine(input.options?.engine) : "direct";
  const autore = engine === "autore";
  if (engine === "rhf" && (input.vision?.length || input.mode === "interactive"))
    throw new HttpError(400, "Three-step LLM supports automatic text extraction only.");
  if (autore) {
    if (input.vision?.length || input.mode === "interactive") throw new HttpError(400, "AutoRE supports automatic text extraction only.");
    await autoREPlan(tboxOf(base!.content));
  }
  const { provider, model, info } = autore
    ? { provider: "autore", model: AUTORE_MODEL, info: { label: "AutoRE", supportsVision: false } }
    : resolveModel(input.provider, input.model, { structured: true });
  if (!autore) validateCliReasoning(provider, model, input.options?.reasoningEffort);
  const { docs, chunks } = await loadInputs(ctx, project.id, input.documentIds);
  const tokenization = autore ? undefined : selectedTokenSettings(docs, provider, model, kind !== "extraction");
  const embedder = kind === "extraction" ? null : configuredEmbedder(project, tokenization);
  const options = { ...defaultOptions(project, input.options, kind), ...(tokenization ? { tokenization } : {}) };
  return { provider, model, info, docs, chunks, options, embedder };
}

function planExtractionSteps(docs: ProjectDocument[], allChunks: DocumentChunk[], vision: Set<string>, opts: RunOptions): RunStep[] {
  const steps: RunStep[] = [];
  // a re-extraction covers only the chunks it was asked for
  const only = opts.onlyChunks?.length ? new Set(opts.onlyChunks) : null;
  const chunks = only ? allChunks.filter((c) => only.has(c.id)) : allChunks;
  for (const d of docs) {
    if (vision.has(d.id)) {
      steps.push({ key: `vision:${d.id}`, kind: "vision", documentId: d.id, label: `${d.name} (vision)` });
      continue;
    }
    const own = chunks.filter((c) => c.documentId === d.id).sort((a, b) => a.ordinal - b.ordinal);
    for (const c of own) {
      const where = c.page
        ? c.pageEnd
          ? `pages ${c.page}–${c.pageEnd}`
          : `page ${c.page}`
        : own.length > 1
          ? `part ${c.ordinal + 1} of ${own.length}`
          : "";
      steps.push({
        key: `chunk:${d.id}:${c.ordinal}`,
        kind: "chunk",
        documentId: d.id,
        chunkId: c.id,
        label: where ? `${d.name} · ${where}` : d.name,
      });
    }
  }
  steps.push({ key: "finalize", kind: "finalize", label: "Merge into the graph and create a draft" });
  return steps;
}

async function loadInputs(
  ctx: ServiceCtx,
  projectId: string,
  documentIds: string[],
): Promise<{ docs: ProjectDocument[]; chunks: DocumentChunk[] }> {
  const ids = [...new Set(documentIds ?? [])];
  if (!ids.length) throw new HttpError(400, "Select at least one document.");
  const all = await ctx.store.documents.list(projectId);
  const docs = ids.map((id) => {
    const d = all.find((x) => x.id === id);
    if (!d) throw new HttpError(404, "One of the selected documents no longer exists.");
    if (d.parseState !== "parsed") throw new HttpError(409, `${d.name} has not been parsed successfully — retry or remove it.`);
    if (!d.charCount || !d.chunkCount) throw new HttpError(409, `${d.name}: configure and create chunks before generation.`);
    return d;
  });
  return { docs, chunks: await ctx.store.documents.chunks(projectId, ids) };
}

/** Recorded spend of a project's runs (priced runs only). */
export async function projectSpend(ctx: ServiceCtx, projectId: string): Promise<number> {
  const [runs, evaluations] = await Promise.all([ctx.store.runs.list(projectId), ctx.store.evaluations.list(projectId)]);
  return runs.reduce((n, r) => n + (r.cost?.actualUsd ?? 0), 0) + evaluations.reduce((n, e) => n + e.recordedCostUsd, 0);
}

export async function createRun(ctx: ServiceCtx, projectId: string, input: CreateRunInput): Promise<RunView> {
  if (input.kind === "alignment") throw new HttpError(400, "Start alignment from an ontology revision.");
  const project = await requireProject(ctx, projectId);
  const runs = await ctx.store.runs.list(projectId);
  if (runs.some((r) => ACTIVE.has(r.status)))
    throw new HttpError(409, "This project already has an active run. Finish, resume or cancel it first.");

  const kind: RunKind = input.kind === "induction" ? "induction" : "extraction";
  if (project.settings.corpus && (kind !== "extraction" || !input.corpus))
    throw new HttpError(409, "Use the corpus extraction plan to prepare this update.");
  if (input.corpus && project.settings.corpus?.updateLease?.id !== input.id)
    throw new HttpError(409, "This corpus update reservation changed. Refresh the extraction plan.");
  let base =
    input.baseRevisionId === undefined
      ? await currentRevision(ctx, projectId)
      : input.baseRevisionId === null
        ? null
        : await requireRevision(ctx, projectId, input.baseRevisionId);
  if (base && input.corpus) base = { ...base, content: input.corpus.baseContent };
  if (input.sourceRunId) await requireRun(ctx, projectId, input.sourceRunId);
  if (kind === "extraction") {
    if (!base || !base.content.modules.length) throw new HttpError(409, "Commit an ontology (T-Box) revision before running extraction.");
    tboxOf(base.content); // 422 when it does not parse
  }

  const { provider, model, info, docs, chunks, options, embedder } = await prepareRun(ctx, project, kind, input, base);

  let steps: RunStep[];
  const vision = new Set((input.vision ?? []).filter((id) => docs.some((d) => d.id === id && d.kind === "pdf")));
  if (kind === "induction") {
    steps = await induction.planSteps(ctx, projectId, chunks, embedder, options);
  } else {
    if (vision.size && !info.supportsVision)
      throw new HttpError(400, `${info.label} cannot read PDFs as images; turn vision off or pick a vision-capable provider.`);
    steps = planExtractionSteps(docs, chunks, vision, options);
  }
  if (!steps.some((s) => EXTRACTION_KINDS.has(s.kind) || s.kind === "terms"))
    throw new HttpError(409, "The selected documents contain no text to work from.");

  // Budget: refuse up front rather than stop half-way.
  const estimate = await estimateFor(ctx, project, kind, base, docs, chunks, steps, provider, model, options);
  const budget = project.settings.budget;
  if (budget?.maxUsdPerRun != null && estimate.usd != null && estimate.usd > budget.maxUsdPerRun) {
    throw new HttpError(
      409,
      `This run is estimated at $${estimate.usd.toFixed(2)}, above the project's per-run budget of $${budget.maxUsdPerRun.toFixed(2)}. Select fewer documents or adjust spending limits in the recovery panel.`,
    );
  }
  if (budget?.maxUsdTotal != null) {
    const spent = await projectSpend(ctx, projectId);
    if (spent >= budget.maxUsdTotal)
      throw new HttpError(
        409,
        `The project has spent $${spent.toFixed(2)} of its $${budget.maxUsdTotal.toFixed(2)} budget. Adjust spending limits in the recovery panel to start again.`,
      );
  }

  const requirementsProject =
    kind === "induction" ? await saveRequirements(ctx, projectId, projectRequirements(await requireProject(ctx, projectId))) : project;
  const now = iso(ctx.now());
  const run: ExtractionRun = {
    ...(kind === "induction"
      ? {
          requirementsSnapshot: {
            version: requirementsHistory(requirementsProject).at(-1)!.number,
            requirements: projectRequirements(requirementsProject),
            purpose: requirementsProject.purpose,
            scope: requirementsProject.scope,
          },
        }
      : {}),
    id: input.id ?? newId("run"),
    ...(input.corpus ? { corpus: input.corpus } : {}),
    projectId,
    ownerId: ctx.user.id,
    status: "queued",
    kind,
    mode: kind === "extraction" && input.mode === "interactive" ? "interactive" : "automatic",
    options,
    config: runConfigFor(project, options, embedder, kind === "extraction" ? extractionVersion(provider, model) : PROMPT_VERSION),
    cost: { estimatedUsd: estimate.usd, actualUsd: estimate.priced ? 0 : null, priced: estimate.priced },
    documentIds: docs.map((d) => d.id),
    documentChecksums: Object.fromEntries(docs.map((d) => [d.id, d.checksum])),
    baseRevisionId: base?.id ?? null,
    ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
    provider,
    model,
    settings: { vision: [...vision] },
    steps,
    completedSteps: 0,
    attempts: 0,
    lease: null,
    usage: { inputTokens: 0, outputTokens: 0 },
    questions: [],
    clarifications: [],
    qaRound: 1,
    qaDone: false,
    notes: [],
    skipped: 0,
    cached: 0,
    createdAt: now,
    updatedAt: now,
  };
  await snapshotRunInputs(ctx, run, docs, chunks, {
    purpose: requirementsProject.purpose,
    scope: requirementsProject.scope,
    requirements: projectRequirements(requirementsProject),
    requirementsVersion: run.requirementsSnapshot?.version ?? null,
    competencyQuestions: requirementsProject.competencyQuestions,
  });
  await ctx.store.runs.create(run);
  ctx.log.info("run.created", {
    requestId: ctx.requestId,
    projectId,
    runId: run.id,
    kind,
    steps: steps.length,
    provider,
    model,
    mode: run.mode,
  });
  await touchProject(ctx, projectId);
  return toView(run, [], ctx.now());
}

/* ───────────────────────── estimate (B9) ───────────────────────── */

export interface RunEstimate {
  steps: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** null when the model has no known price */
  usd: number | null;
  priced: boolean;
  /** chunks the relevance screen would skip */
  screened: number;
  /** chunks answered from the result cache */
  cached: number;
}

async function estimateFor(
  ctx: ServiceCtx,
  project: Project,
  kind: RunKind,
  base: RevisionWithContent | null,
  docs: ProjectDocument[],
  chunks: DocumentChunk[],
  steps: RunStep[],
  provider: string,
  model: string,
  options: RunOptions,
): Promise<RunEstimate> {
  let input = 0;
  let output = 0;
  let calls = 0;
  const screened = 0;
  let cached = 0;
  if (kind === "induction") {
    const e = induction.estimateTokens(steps, chunks);
    input = e.input;
    output = e.output;
    calls = e.calls;
  } else {
    const tbox = tboxOf(base!.content);
    const system = tokensOf(renderTBox(tbox).length) + 900;
    const byId = new Map(chunks.map((c) => [c.id, c]));
    const key = tboxHash(base!.content);
    for (const s of steps) {
      if (s.kind === "chunk") {
        const c = byId.get(s.chunkId!);
        if (!c) continue;
        if (
          options.reuseCache !== false &&
          (await cacheHas(ctx, project.id, extractionCacheKey(c, key, provider, model, extractionVariant(options))))
        ) {
          cached++;
          continue;
        }
        const ct = tokensOf(c.text.length);
        if (options.engine === "autore") {
          // Subject and fact calls depend on earlier model outputs. Estimate one subject per property.
          const n = 1 + 2 * (tbox.objectProps.length + tbox.dataProps.length);
          calls += n;
          input += n * (ct + 120);
          output += n * 64;
        } else {
          const stages = options.engine === "rhf" && (tbox.objectProps.length || tbox.dataProps.length) ? 3 : 1;
          input += stages * (system + ct + 400);
          output += stages * Math.min(16_000, Math.round(ct * 0.6) + 300);
          calls += stages;
        }
      } else if (s.kind === "vision") {
        const d = docs.find((x) => x.id === s.documentId);
        input += system + (d?.pageCount ?? 5) * 1600;
        output += 4000;
        calls++;
      }
    }
  }
  const price = priceOf(provider, model);
  return {
    steps: steps.length,
    modelCalls: calls,
    inputTokens: input,
    outputTokens: output,
    usd: price ? round4((input * price.input + output * price.output) / 1e6) : null,
    priced: !!price,
    screened,
    cached,
  };
}

export async function estimateRun(ctx: ServiceCtx, projectId: string, input: CreateRunInput): Promise<RunEstimate> {
  const project = await requireProject(ctx, projectId);
  const kind: RunKind = input.kind === "induction" ? "induction" : "extraction";
  let base =
    input.baseRevisionId === undefined
      ? await currentRevision(ctx, projectId)
      : input.baseRevisionId === null
        ? null
        : await requireRevision(ctx, projectId, input.baseRevisionId);
  if (base && input.corpus) base = { ...base, content: input.corpus.baseContent };
  if (kind === "extraction" && (!base || !base.content.modules.length))
    throw new HttpError(409, "Commit an ontology (T-Box) revision before estimating extraction.");
  const { provider, model, docs, chunks, options } = await prepareRun(ctx, project, kind, input, base);
  const vision = new Set((input.vision ?? []).filter((id) => docs.some((d) => d.id === id && d.kind === "pdf")));
  // Estimation must not generate embeddings or incur model spend before Build is pressed.
  const steps =
    kind === "induction"
      ? await induction.planSteps(ctx, projectId, chunks, null, options)
      : planExtractionSteps(docs, chunks, vision, options);
  return estimateFor(ctx, project, kind, base, docs, chunks, steps, provider, model, options);
}

/* ───────────────────────── extraction cache ───────────────────────── */

const CACHE_DIR = "cache";
const cachePath = (projectId: string, key: string) => `${projectId}/${CACHE_DIR}/${key}.json`;

function extractionVersion(provider: string, model: string) {
  return compactExtraction(provider, model) ? PROMPT_VERSION + "-compact1" : PROMPT_VERSION;
}

export function extractionCacheKey(
  chunk: Pick<DocumentChunk, "text" | "sectionPath" | "overlap">,
  tboxKey: string,
  provider: string,
  model: string,
  variant = extractionVariant(undefined),
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        extractionVersion(provider, model),
        variant,
        provider,
        model,
        tboxKey,
        chunk.sectionPath ?? [],
        chunk.overlap ?? 0,
        chunk.text,
      ]),
    )
    .digest("hex")
    .slice(0, 40);
}

interface CachedExtraction {
  abox: ABoxResult;
  notes: string[];
  unmatched: UnmatchedTerm[];
}

async function cacheHas(ctx: ServiceCtx, projectId: string, key: string): Promise<boolean> {
  return !!(await ctx.store.blobs.get(cachePath(projectId, key)).catch(() => null));
}

async function cacheGet(ctx: ServiceCtx, projectId: string, key: string): Promise<CachedExtraction | null> {
  const bytes = await ctx.store.blobs.get(cachePath(projectId, key)).catch(() => null);
  if (!bytes) return null;
  try {
    return JSON.parse(bytes.toString("utf8")) as CachedExtraction;
  } catch {
    return null;
  }
}

async function cachePut(ctx: ServiceCtx, projectId: string, key: string, value: CachedExtraction): Promise<void> {
  await ctx.store.blobs.put(cachePath(projectId, key), Buffer.from(JSON.stringify(value)), "application/json").catch(() => {});
}

export interface AdvanceResult {
  run: RunView;
  /** the client should wait this long before asking again (busy / backoff) */
  waitMs?: number;
}

export function isTransient(e: unknown): boolean {
  if (e instanceof ProviderError) return e.retryable;
  if (e instanceof TruncatedOutputError) return false;
  if (e instanceof HttpError) return false;
  // network failures, timeouts
  return e instanceof Error && /timeout|ECONNRESET|ETIMEDOUT|fetch failed|socket/i.test(e.message);
}

export interface StepOutput {
  trace?: JobCheckpoint["trace"];
  abox: ABoxResult;
  notes: string[];
  usage: JobCheckpoint["usage"];
  questions?: ExtractionRun["questions"];
  unmatched?: UnmatchedTerm[];
  summary?: string;
  payload?: unknown;
  via?: JobCheckpoint["via"];
}

const EMPTY: ABoxResult = { individuals: [] };
const toUsage = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }): JobCheckpoint["usage"] => ({
  inputTokens: u.input_tokens ?? 0,
  outputTokens: u.output_tokens ?? 0,
  ...(u.cache_read_input_tokens != null ? { cachedInputTokens: u.cache_read_input_tokens } : {}),
});
function addUsage(a: JobCheckpoint["usage"], b: JobCheckpoint["usage"]): JobCheckpoint["usage"] {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(a.cachedInputTokens != null || b.cachedInputTokens != null
      ? { cachedInputTokens: (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0) }
      : {}),
  };
}

/** Merge all extraction checkpoints so far (in planned order). */
function mergedSoFar(run: ExtractionRun, cps: JobCheckpoint[]): ABoxResult {
  const byKey = new Map(cps.map((c) => [c.key, c]));
  const parts = run.steps.filter((s) => EXTRACTION_KINDS.has(s.kind)).flatMap((s) => (byKey.has(s.key) ? [byKey.get(s.key)!.abox] : []));
  return mergeAboxes(parts).abox;
}

/** The run's result before post-processing: base graph (incremental) + every part + the last clarification round. */
function assemble(run: ExtractionRun, cps: JobCheckpoint[], base: RevisionWithContent): { abox: ABoxResult; notes: string[] } {
  const byKey = new Map(cps.map((c) => [c.key, c]));
  const parts = run.steps.filter((s) => EXTRACTION_KINDS.has(s.kind)).flatMap((s) => (byKey.has(s.key) ? [byKey.get(s.key)!.abox] : []));
  const lastQa = cps.filter((c) => c.key.startsWith("qa:")).sort((a, b) => b.ordinal - a.ordinal)[0];
  if (lastQa) parts.push(lastQa.abox);
  const incremental = run.options?.incremental !== false;
  return mergeAboxes(incremental && base.content.abox ? [base.content.abox, ...parts] : parts);
}

/** The latest whole A-Box: the last post-processing checkpoint, else the assembled result. */
function latestAbox(run: ExtractionRun, cps: JobCheckpoint[], base: RevisionWithContent): ABoxResult {
  const byKey = new Map(cps.map((c) => [c.key, c]));
  const post = run.steps.filter((s) => STAGE[s.kind] > QA_STAGE && s.kind !== "finalize" && byKey.has(s.key));
  return post.length ? byKey.get(post[post.length - 1].key)!.abox : assemble(run, cps, base).abox;
}

async function verifyPinnedDocument(ctx: ServiceCtx, run: ExtractionRun, documentId: string): Promise<ProjectDocument> {
  const doc = await ctx.store.documents.get(run.projectId, documentId).catch(() => null);
  if (!doc) throw new HttpError(409, "A document used by this run was removed. Start a new run.");
  if (doc.checksum !== run.documentChecksums[documentId])
    throw new HttpError(409, `${doc.name} changed since this run started. Start a new run.`);
  return doc;
}

async function runExtractionStep(
  ctx: ServiceCtx,
  run: ExtractionRun,
  step: RunStep,
  base: RevisionWithContent,
  tbox: TBoxModel,
  cps: JobCheckpoint[],
  call: CallContext,
): Promise<StepOutput> {
  const tboxKey = tboxHash(base.content);

  if (step.kind === "chunk") {
    const doc = await verifyPinnedDocument(ctx, run, step.documentId!);
    const [chunk] = (await ctx.store.documents.chunks(run.projectId, [doc.id])).filter((c) => c.id === step.chunkId);
    if (!chunk) throw new HttpError(409, `${doc.name} was re-parsed since this run started. Start a new run.`);
    const documentText = await ctx.store.documents.getText(run.projectId, doc.id);
    const pages = documentText?.pages;
    const trace: NonNullable<JobCheckpoint["trace"]> = { durationMs: 0, input: { chunkIds: [chunk.id] } };
    const located = (out: CachedExtraction, usage: StepOutput["usage"], via?: JobCheckpoint["via"]): StepOutput => {
      const abox = run.corpus
        ? respectCorpusEdits(
            documentOrigins(
              normalizeCorpusLiterals(
                resolveEvidence(preserveCorpusDecisions(out.abox, run.corpus.identityIndex ?? base.content.abox ?? EMPTY), {
                  documentId: doc.id,
                  chunk,
                  pages,
                }),
                tbox,
              ),
              doc.id,
              chunk.id,
              run.id,
            ),
            base.content.abox ?? { individuals: [] },
            base.content.corpus?.suppressed ?? [],
          )
        : resolveEvidence(out.abox, { documentId: doc.id, chunk, pages, runId: run.id });
      return {
        abox,
        notes: out.notes,
        unmatched: out.unmatched.map((u) => ({ ...u, documentId: doc.id, chunkId: chunk.id })),
        usage,
        via,
        trace,
      };
    };

    const key = extractionCacheKey(chunk, tboxKey, run.provider, run.model, extractionVariant(run.options));
    const hit = run.options?.reuseCache === false ? null : await cacheGet(ctx, run.projectId, key);
    if (hit) return located(hit, { inputTokens: 0, outputTokens: 0 }, "cache");
    const documents = [{ name: step.label, text: chunk.text }];
    trace.input = { chunkIds: [chunk.id], schema: tbox };
    trace.diagnostics = { engine: run.options?.engine, fullSchema: run.options?.engine === "direct" };
    const res =
      run.options?.engine === "autore"
        ? await extractAutoRE(tbox, documents, call.signal)
        : await (run.options?.engine === "rhf" ? extractRHF : extractABox)(
            { tbox, documents, proposeTerms: !run.corpus, style: run.options?.promptStyle, context: chunk.sectionPath?.join(" > ") },
            call,
          );
    const out: CachedExtraction = { abox: res.abox, notes: res.notes, unmatched: res.unmatched };
    await cachePut(ctx, run.projectId, key, out);
    return located(out, toUsage(res.usage));
  }

  if (step.kind === "vision") {
    const doc = await verifyPinnedDocument(ctx, run, step.documentId!);
    const bytes = await ctx.store.blobs.get(doc.storagePath);
    if (!bytes) throw new HttpError(410, `The original of ${doc.name} is no longer in storage.`);
    const text = (await ctx.store.documents.getText(run.projectId, doc.id))?.text ?? "";
    const res = await extractABox(
      {
        tbox,
        proposeTerms: !run.corpus,
        documents: [{ name: doc.name, text, asVision: true, pdfBase64: bytes.toString("base64") }],
        knownIndividuals: mergedSoFar(run, cps),
      },
      call,
    );
    return {
      abox: run.corpus
        ? respectCorpusEdits(
            documentOrigins(
              normalizeCorpusLiterals(
                resolveEvidence(preserveCorpusDecisions(res.abox, run.corpus.identityIndex ?? base.content.abox ?? EMPTY), {
                  documentId: doc.id,
                  chunk: null,
                  documentText: text,
                }),
                tbox,
              ),
              doc.id,
              undefined,
              run.id,
            ),
            base.content.abox ?? { individuals: [] },
            base.content.corpus?.suppressed ?? [],
          )
        : resolveEvidence(res.abox, { documentId: doc.id, chunk: null, documentText: text, runId: run.id }),
      notes: res.notes,
      unmatched: res.unmatched.map((u) => ({ ...u, documentId: doc.id })),
      usage: toUsage(res.usage),
    };
  }

  if (step.kind === "qa") {
    // Documents whole (bounded), the merged result so far, and all answers given.
    const chunks = await ctx.store.documents.chunks(run.projectId, run.documentIds);
    const docs = await ctx.store.documents.list(run.projectId);
    const documents: { name: string; text: string }[] = [];
    let budget = QA_DOC_CHARS;
    let truncated = false;
    for (const id of run.documentIds) {
      const doc = docs.find((d) => d.id === id);
      if (!doc) continue;
      const own = chunks.filter((c) => c.documentId === id).sort((a, b) => a.ordinal - b.ordinal);
      // Overlapping chunks: rebuild the text from the non-repeated parts.
      const text = own.map((c) => c.text.slice(c.overlap ?? 0)).join("\n\n");
      if (budget <= 0) {
        truncated = true;
        break;
      }
      documents.push({ name: doc.name, text: text.slice(0, budget) });
      if (text.length > budget) truncated = true;
      budget -= text.length;
    }
    const previous = cps.filter((c) => c.key.startsWith("qa:")).sort((a, b) => b.ordinal - a.ordinal)[0]?.abox ?? mergedSoFar(run, cps);
    const res = await refineABox({ tbox, documents, clarifications: run.clarifications, previousAbox: previous }, call);
    const located = resolveAgainstChunks(res.abox, chunks);
    const notes = truncated
      ? [...res.notes, `clarification round ${run.qaRound} read the first ${Math.round(QA_DOC_CHARS / 1000)}k characters of the documents`]
      : res.notes;
    return { abox: located, notes, usage: toUsage(res.usage), questions: res.questions, unmatched: res.unmatched };
  }

  throw new Error(`unknown step kind ${step.kind}`);
}

/** Refinement reads whole documents, so its quotes are located against every chunk. */
function resolveAgainstChunks(abox: ABoxResult, chunks: DocumentChunk[]): ABoxResult {
  const locate = (quote: string) => {
    for (const c of chunks) {
      if (locateQuote(quote, c.text)) return c;
    }
    return null;
  };
  return {
    individuals: abox.individuals.map((ind) => {
      const q = ind.evidence?.[0]?.quote ?? ind.sourceEvidence;
      const chunk = q ? locate(q) : null;
      return chunk ? resolveEvidence({ individuals: [ind] }, { documentId: chunk.documentId, chunk }).individuals[0] : ind;
    }),
  };
}

/** Merge checkpoints into a draft revision. */
async function finalizeExtraction(
  ctx: ServiceCtx,
  run: ExtractionRun,
  cps: JobCheckpoint[],
): Promise<{ revisionId: string; notes: string[]; proposals: ExtractionRun["proposals"]; pendingFacts: ExtractionRun["pendingFacts"] }> {
  const storedBase = await requireRevision(ctx, run.projectId, run.baseRevisionId!);
  const base = run.corpus ? { ...storedBase, content: run.corpus.baseContent } : storedBase;
  const tbox = tboxOf(base.content);
  const { notes } = assemble(run, cps, base);
  let abox = latestAbox(run, cps, base);
  if (run.corpus)
    abox = suppressFacts(preserveCorpusDecisions(abox, storedBase.content.abox ?? EMPTY), base.content.corpus?.suppressed ?? []);
  const assessment = assessChanges(abox, tbox);
  if (assessment.shared.length) notes.push("Review shared instances before accepting proposals (" + assessment.shared.length + ").");
  if (!run.options?.resolveEntities) {
    const dups = findPossibleDuplicates(abox).filter((g) => !assessment.mergeConflict(g.ids));
    if (dups.length)
      notes.push(
        `${dups.length} possible duplicate group${dups.length === 1 ? "" : "s"} (same label, different ids) — review before committing`,
      );
  }
  const unmatched = cps.flatMap((c) => c.unmatched ?? []);
  const pendingFacts = pendingFromUnmatched(unmatched);
  const proposals = linkPending(await classifyProposals(await groupProposals(unmatched, tbox, null), tbox, null), pendingFacts, unmatched);
  if (proposals.length)
    notes.push(
      `${proposals.length} idea${proposals.length === 1 ? "" : "s"} the ontology has no term for — see the proposed additions on this run`,
    );

  // Keep prior review decisions and queue new facts for manual review.
  const incremental = run.options?.incremental !== false;
  const baseKeys = new Set(incremental && base.content.abox ? listFacts(base.content.abox).map((f) => f.key) : []);
  const validation = validateABox(abox, tbox, base.content.baseIri || tbox.baseIri);
  for (const { owners, property, target } of assessment.shared) {
    for (const owner of owners)
      validation.push({ severity: "warn", id: owner.id, prop: property, where: owner.id, message: "Check shared instance " + target.id });
  }
  const reviewed = autoReview(abox, validation, {
    gate: "flag",
    acceptAt: FACT_ACCEPT_THRESHOLD,
    runId: run.id,
    at: iso(ctx.now()),
    skip: baseKeys,
  });
  if (run.options?.evidenceGate !== "off") {
    const fresh = listFacts(reviewed.abox).filter((f) => !baseKeys.has(f.key));
    const n = (s: string) => fresh.filter((f) => f.status === s).length;
    notes.push(
      `${fresh.length} new fact${fresh.length === 1 ? "" : "s"}: ${n("accepted")} trusted automatically, ${n("candidate")} waiting for review${n("rejected") ? `, ${n("rejected")} rejected` : ""}`,
    );
  }

  const docs = run.documentIds.length;
  const baseCount = incremental ? (base.content.abox?.individuals.length ?? 0) : 0;
  const added = abox.individuals.length - baseCount;
  const previousSources = storedBase.content.corpus?.sources ?? [];
  const replacements =
    run.corpus?.nextSources.filter((s) => previousSources.some((old) => old.memberId === s.memberId && old.checksum !== s.checksum))
      .length ?? 0;
  const newDocuments = run.corpus?.nextSources.filter((s) => !previousSources.some((old) => old.memberId === s.memberId)).length ?? 0;
  const previousIds = new Set(storedBase.content.abox?.individuals.map((i) => i.id) ?? []);
  const newEntities = abox.individuals.filter((i) => !previousIds.has(i.id)).length;
  const rev = await createRevision(ctx, run.projectId, {
    parentId: run.baseRevisionId,
    content: {
      modules: base.content.modules,
      abox: reviewed.abox,
      baseIri: base.content.baseIri,
      ...(run.corpus
        ? {
            corpus: {
              ...base.content.corpus!,
              sources: run.corpus.nextSources.map((source) =>
                run.documentIds.includes(source.documentId)
                  ? {
                      ...source,
                      runId: run.id,
                      cached: cps.filter(
                        (c) => c.via === "cache" && run.steps.find((s) => s.key === c.key)?.documentId === source.documentId,
                      ).length,
                      screened: cps.filter(
                        (c) => c.via === "screen" && run.steps.find((s) => s.key === c.key)?.documentId === source.documentId,
                      ).length,
                    }
                  : source,
              ),
              losses: base.content.corpus!.losses.filter((l) => !listFacts(reviewed.abox).some((f) => corpusFactKey(f) === l.key)),
            },
          }
        : {}),
    },
    source: "extraction",
    corpusInternal: !!run.corpus,
    summary: run.corpus
      ? `${newDocuments ? `Added ${newDocuments} document${newDocuments === 1 ? "" : "s"}` : "Updated knowledge graph"}${replacements ? `; replaced ${replacements} document${replacements === 1 ? "" : "s"}` : ""} · ${newEntities} new ${newEntities === 1 ? "entity" : "entities"}`
      : baseCount
        ? `Extraction: ${Math.max(0, added)} new individuals from ${docs} document${docs === 1 ? "" : "s"}, merged into ${baseCount} existing`
        : `Extraction: ${abox.individuals.length} individuals from ${docs} document${docs === 1 ? "" : "s"}`,
    runId: run.id,
  });
  return { revisionId: rev.id, notes, proposals, pendingFacts };
}

function ordinalOf(run: ExtractionRun, step: RunStep): number {
  return step.kind === "qa" ? 100_000 + run.qaRound : run.steps.findIndex((s) => s.key === step.key);
}

function acquireAdvanceLease(ctx: ServiceCtx, projectId: string, id: string) {
  // Allow the whole extraction step to finish before its lease expires.
  return ctx.store.runs.acquireLease(
    projectId,
    id,
    ctx.requestId,
    Math.max(LEASE_TTL_MS, executionSettings().timeoutMs + 30_000),
    ctx.now(),
  );
}

function requireActiveEngine(run: { kind?: RunKind; options?: RunOptions }) {
  if ((run.kind ?? "extraction") === "extraction" && !run.options?.engine)
    throw new HttpError(409, "This extraction workflow was archived. Start a new extraction with Direct LLM, Three-step LLM or AutoRE.");
}

export function advanceRun(ctx: ServiceCtx, projectId: string, id: string): Promise<AdvanceResult> {
  return withExecutionSettings(() => advanceRunWithSettings(ctx, projectId, id));
}
async function advanceRunWithSettings(ctx: ServiceCtx, projectId: string, id: string): Promise<AdvanceResult> {
  let run = await requireRun(ctx, projectId, id);
  const view = async (r: ExtractionRun) => toView(r, await ctx.store.runs.checkpoints(projectId, id), ctx.now());

  if (TERMINAL.has(run.status) || run.status === "awaiting_answers" || run.status === "paused") return { run: await view(run) };

  if (activeSteps >= MAX_ACTIVE_STEPS) return { run: await view(run), waitMs: 3000 };
  activeSteps++;
  const holder = ctx.requestId;
  let leased = false;
  const started = Date.now();
  let batch: RunStep[] = [];
  try {
    const acquired = await acquireAdvanceLease(ctx, projectId, id);
    if (!acquired) return { run: await view(run), waitMs: 3000 };
    leased = true;
    run = acquired;
    // re-check after taking the lease: a cancel may have landed in between
    if (TERMINAL.has(run.status) || run.status === "awaiting_answers" || run.status === "paused") return { run: await view(run) };
    if (run.status === "queued")
      run = await ctx.store.runs.update(projectId, id, { status: "running", updatedAt: iso(ctx.now()) }, ["queued"]);
    if (run.status !== "running") return { run: await view(run) };
    requireActiveEngine(run);

    const cps = await ctx.store.runs.checkpoints(projectId, id);
    if (run.kind === "alignment") {
      const steps = alignmentJobs.refinedAlignmentSteps(run, cps);
      const usage = alignmentJobs.alignmentUsage(cps, run.uncheckpointedUsage);
      const completedSteps = cps.filter((cp) => steps.some((step) => step.key === cp.key)).length;
      if (
        steps.length !== run.steps.length ||
        completedSteps !== run.completedSteps ||
        usage.inputTokens !== run.usage.inputTokens ||
        usage.outputTokens !== run.usage.outputTokens
      ) {
        const actual = run.alignment!.setup.verify ? costUsd(run.provider, run.model, usage) : 0;
        run = await ctx.store.runs.update(projectId, id, {
          steps,
          usage,
          completedSteps,
          cost: { estimatedUsd: run.cost?.estimatedUsd ?? null, actualUsd: actual == null ? null : round4(actual), priced: actual != null },
        });
      }
    }
    batch = nextSteps(run, stepsDone(cps), isCliProvider(run.provider) ? executionSettings().cliConcurrency : PARALLEL_STEPS);
    if (!batch.length) {
      // Crash recovery: a clarification round was checkpointed but the run was
      // never moved on. Re-derive the state from the checkpoint.
      const qa = run.mode === "interactive" && !run.qaDone ? cps.find((c) => c.key === `qa:${run.qaRound}`) : undefined;
      if (qa) {
        const questions = qa.questions ?? [];
        run = await ctx.store.runs.update(
          projectId,
          id,
          questions.length ? { status: "awaiting_answers", questions } : { qaDone: true, questions: [] },
          ["running"],
        );
      }
      return { run: await view(run) };
    }

    // Budget (B9): stop before spending more than the run may.
    const project = await requireProject(ctx, projectId);
    const cap = project.settings.budget?.maxUsdPerRun;
    const price = priceOf(run.provider, run.model);
    if (
      cap != null &&
      run.cost?.actualUsd != null &&
      run.cost.actualUsd >= cap &&
      (run.kind !== "alignment" || (batch[0].kind === "alignment_verify" && (!price || price.input > 0 || price.output > 0)))
    ) {
      run = await ctx.store.runs.update(
        projectId,
        id,
        {
          status: "failed",
          error: `Stopped at the per-run budget of $${cap.toFixed(2)} (spent $${run.cost.actualUsd.toFixed(2)}). Adjust spending limits in the recovery panel, then retry unfinished work. Completed steps are kept.`,
          updatedAt: iso(ctx.now()),
        },
        ["running"],
      );
      return { run: await view(run) };
    }

    const kind = kindOf(run);
    const call: CallContext = {
      provider: run.provider as CallContext["provider"],
      model: run.model,
      reasoningEffort: run.options?.reasoningEffort,
    };
    const embedder = kind === "extraction" ? null : configuredEmbedder(project, run.options?.tokenization);

    // Controls can arrive while reading checkpoints, refining the plan or checking budgets.
    const controlled = await requireRun(ctx, projectId, id);
    if (controlled.status !== "running") return { run: await view(controlled) };
    if (batch[0].kind === "finalize") {
      const previous = cps.find((cp) => cp.key === "finalize");
      const recorded = previous?.payload as { revisionId?: string; proposals?: TermProposal[]; pendingFacts?: PendingFact[] } | undefined;
      const result = recorded?.revisionId
        ? {
            revisionId: recorded.revisionId,
            notes: previous?.notes ?? [],
            proposals: recorded.proposals,
            pendingFacts: recorded.pendingFacts,
          }
        : kind === "alignment"
          ? { ...(await alignmentJobs.finalizeAlignment(ctx, run, cps)), proposals: undefined, pendingFacts: undefined }
          : kind === "induction"
            ? { ...(await induction.finalize(ctx, run, cps)), proposals: undefined, pendingFacts: undefined }
            : await finalizeExtraction(ctx, run, cps);
      const finalRevision = await requireRevision(ctx, projectId, result.revisionId);
      await ctx.store.runs.putCheckpoint(projectId, {
        runId: id,
        key: "finalize",
        ordinal: run.steps.length - 1,
        abox: finalRevision.content.abox ?? EMPTY,
        notes: result.notes,
        payload: {
          revisionId: result.revisionId,
          modules: finalRevision.content.modules,
          proposals: result.proposals ?? [],
          pendingFacts: result.pendingFacts ?? [],
        },
        trace: { durationMs: Date.now() - started, input: { checkpointKeys: cps.map((c) => c.key), baseRevisionId: run.baseRevisionId } },
        usage: { inputTokens: 0, outputTokens: 0 },
        createdAt: iso(ctx.now()),
      });
      const afterFinal = await requireRun(ctx, projectId, id);
      if (afterFinal.status === "paused" || afterFinal.status === "cancelled") {
        const saved = await ctx.store.runs.update(projectId, id, {
          resultRevisionId: result.revisionId,
          completedSteps: run.steps.length,
          updatedAt: iso(ctx.now()),
        });
        return { run: await view(saved) };
      }
      run = await ctx.store.runs.update(
        projectId,
        id,
        {
          status: "ready_for_review",
          resultRevisionId: result.revisionId,
          completedSteps: run.steps.length,
          attempts: 0,
          error: undefined,
          notes: [...new Set([...run.notes, ...result.notes])].slice(-50),
          ...(result.proposals ? { proposals: result.proposals } : {}),
          ...(result.pendingFacts?.length ? { pendingFacts: result.pendingFacts } : {}),
          updatedAt: iso(ctx.now()),
        },
        ["running"],
      );
      ctx.log.info("run.ready", {
        requestId: ctx.requestId,
        projectId,
        runId: id,
        revisionId: result.revisionId,
        ms: Date.now() - started,
      });
      return { run: await view(run) };
    }

    const storedBase = run.kind !== "alignment" && run.baseRevisionId ? await requireRevision(ctx, projectId, run.baseRevisionId) : null;
    const base = storedBase && run.corpus ? { ...storedBase, content: run.corpus.baseContent } : storedBase;
    const tbox = base && base.content.modules.length ? tboxOf(base.content) : null;
    const results = await Promise.allSettled(
      batch.map(async (step) => {
        const stepStarted = Date.now();
        const checked = await withGenerationBudget(run.options?.tokenization?.generation, () =>
          kind === "alignment"
            ? alignmentJobs.runAlignmentStep(run, step, cps, call)
            : kind === "induction"
              ? induction.runStep(ctx, run, step, cps, call, embedder, base)
              : runExtractionStep(ctx, run, step, base!, tbox!, cps, call),
        );
        const out = checked.value;
        return {
          ...out,
          trace: {
            ...out.trace,
            durationMs: Date.now() - stepStarted,
            diagnostics: {
              tokenRequestChecks: checked.checks,
              configurationAtExecution: runConfigFor(
                project,
                run.options ?? defaultOptions(project, undefined, kind),
                embedder,
                kind === "extraction" ? extractionVersion(run.provider, run.model) : PROMPT_VERSION,
              ),
              ...out.trace?.diagnostics,
            },
            input: {
              documentId: step.documentId ?? null,
              chunkIds: step.chunkIds ?? (step.chunkId ? [step.chunkId] : []),
              checkpointKeys: cps.map((c) => c.key),
              ...(kind === "induction"
                ? {
                    requirements: projectForBuild(project, run).settings.requirements ?? null,
                    requirementsVersion: run.requirementsSnapshot?.version ?? null,
                    purpose: projectForBuild(project, run).purpose,
                    scope: projectForBuild(project, run).scope,
                  }
                : {}),
              ...out.trace?.input,
            },
          },
        };
      }),
    );

    // Checkpoint every step that succeeded, even when a sibling failed.
    let usageAdd = { inputTokens: 0, outputTokens: 0 };
    let skipped = 0;
    let cached = 0;
    const notes: string[] = [];
    let qaOut: StepOutput | null = null;
    for (let i = 0; i < batch.length; i++) {
      const r = results[i];
      if (r.status !== "fulfilled") continue;
      const step = batch[i];
      const out = r.value;
      const inserted = await ctx.store.runs.putCheckpoint(projectId, {
        runId: id,
        key: step.key,
        ordinal: ordinalOf(run, step),
        abox: out.abox,
        notes: out.notes,
        ...(out.questions ? { questions: out.questions } : {}),
        ...(out.unmatched?.length ? { unmatched: out.unmatched } : {}),
        ...(out.summary !== undefined ? { summary: out.summary } : {}),
        ...(out.payload !== undefined ? { payload: out.payload } : {}),
        ...(out.via ? { via: out.via } : {}),
        trace: out.trace,
        usage: out.usage,
        createdAt: iso(ctx.now()),
      });
      if (!inserted) {
        ctx.log.warn("run.checkpoint_duplicate", { requestId: ctx.requestId, projectId, runId: id, step: step.key });
        continue;
      }
      usageAdd = addUsage(usageAdd, out.usage);
      if (out.via === "screen") skipped++;
      if (out.via === "cache") cached++;
      notes.push(...out.notes);
      if (step.kind === "qa") qaOut = out;
      ctx.log.info("run.step_done", {
        requestId: ctx.requestId,
        projectId,
        runId: id,
        step: step.key,
        ms: Date.now() - started,
        inputTokens: out.usage.inputTokens,
        outputTokens: out.usage.outputTokens,
        via: out.via,
      });
    }

    // A truncated response still consumed provider tokens, even without a checkpoint.
    let failedUsage = toUsage({});
    for (const result of results) {
      if (result.status !== "rejected") continue;
      const failed = result.reason?.usage as
        { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number } | undefined;
      if (Number.isFinite(failed?.input_tokens) && Number.isFinite(failed?.output_tokens)) {
        const accounted = toUsage({
          input_tokens: Math.max(0, failed!.input_tokens!),
          output_tokens: Math.max(0, failed!.output_tokens!),
          cache_read_input_tokens: failed!.cache_read_input_tokens,
        });
        usageAdd = addUsage(usageAdd, accounted);
        failedUsage = addUsage(failedUsage, accounted);
      }
    }
    const fresh = await requireRun(ctx, projectId, id);
    const uncheckpointedUsage = addUsage(fresh.uncheckpointedUsage ?? toUsage({}), failedUsage);
    const usage =
      fresh.kind === "alignment"
        ? alignmentJobs.alignmentUsage(await ctx.store.runs.checkpoints(projectId, id), uncheckpointedUsage)
        : addUsage(fresh.usage, usageAdd);
    const actual = fresh.kind === "alignment" && !fresh.alignment?.setup.verify ? 0 : costUsd(fresh.provider, fresh.model, usage);
    const planned = new Set(run.steps.map((s) => s.key));
    const patch: Partial<ExtractionRun> = {
      completedSteps: Math.min(
        run.steps.length - 1,
        (await ctx.store.runs.checkpoints(projectId, id)).filter((c) => planned.has(c.key)).length,
      ),
      notes: [...new Set([...fresh.notes, ...notes])].slice(-50),
      usage,
      ...(fresh.kind === "alignment" ? { uncheckpointedUsage } : {}),
      cost: { estimatedUsd: fresh.cost?.estimatedUsd ?? null, actualUsd: actual == null ? null : round4(actual), priced: actual != null },
      skipped: (fresh.skipped ?? 0) + skipped,
      cached: (fresh.cached ?? 0) + cached,
      updatedAt: iso(ctx.now()),
    };
    if (qaOut && fresh.status !== "cancelled" && fresh.status !== "paused") {
      const questions = qaOut.questions ?? [];
      if (questions.length && run.qaRound < MAX_QA_ROUNDS) {
        patch.status = "awaiting_answers";
        patch.questions = questions;
      } else {
        patch.qaDone = true;
        patch.questions = [];
      }
    }
    const failure = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (!failure) {
      patch.attempts = 0;
      patch.error = undefined;
      run = await ctx.store.runs.update(projectId, id, patch, patch.status ? ["running"] : undefined);
      return { run: await view(run) };
    }
    await ctx.store.runs.update(projectId, id, patch, patch.status ? ["running"] : undefined);
    throw failure.reason;
  } catch (e) {
    const transient = isTransient(e);
    const fresh = await requireRun(ctx, projectId, id);
    const attempts = fresh.attempts + 1;
    const message = e instanceof Error ? e.message : "Processing failed.";
    ctx.log.warn("run.step_failed", {
      requestId: ctx.requestId,
      projectId,
      runId: id,
      step: batch.map((s) => s.key).join(","),
      transient,
      attempts,
      ms: Date.now() - started,
    });
    if (fresh.status === "cancelled" || fresh.status === "paused") return { run: await view(fresh) };
    if (transient && attempts < executionSettings().maxStepAttempts) {
      run = await ctx.store.runs.update(projectId, id, { attempts, error: `Retrying after: ${message}`, updatedAt: iso(ctx.now()) });
      return { run: await view(run), waitMs: Math.min(30_000, 2000 * 2 ** (attempts - 1)) };
    }
    run = await ctx.store.runs.update(projectId, id, { status: "failed", attempts, error: message, updatedAt: iso(ctx.now()) }, [
      "queued",
      "running",
    ]);
    return { run: await view(run) };
  } finally {
    activeSteps--;
    if (leased) await ctx.store.runs.releaseLease(projectId, id, holder).catch(() => {});
  }
}

/* ───────────────────────── user actions ───────────────────────── */

export async function cancelRun(ctx: ServiceCtx, projectId: string, id: string): Promise<RunView> {
  const run = await requireRun(ctx, projectId, id);
  if (!ACTIVE.has(run.status) && run.status !== "paused")
    throw new HttpError(409, `A ${run.status.replace(/_/g, " ")} run cannot be cancelled.`);
  const next = await ctx.store.runs.update(projectId, id, { status: "cancelled", updatedAt: iso(ctx.now()) }, [
    "queued",
    "running",
    "paused",
    "awaiting_answers",
  ]);
  ctx.log.info("run.cancelled", { requestId: ctx.requestId, projectId, runId: id });
  return toView(next, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
}

/** Failed or cancelled → running again; completed steps are kept and not repeated. */
export async function retryRun(ctx: ServiceCtx, projectId: string, id: string): Promise<RunView> {
  const run = await requireRun(ctx, projectId, id);
  requireActiveEngine(run);
  if (!["failed", "cancelled", "paused"].includes(run.status))
    throw new HttpError(409, "Only paused, failed or cancelled runs can be resumed.");
  if (run.corpus) {
    if (run.options?.engine === "autore") await autoREPlan(tboxOf(run.corpus.baseContent));
    else resolveModel(run.provider, run.model, { structured: true });
    for (let attempt = 0; attempt < 8; attempt++) {
      const project = await requireProject(ctx, projectId),
        meta = project.settings.corpus!;
      if (run.options?.engine !== "autore" && (project.settings.provider !== run.provider || project.settings.model !== run.model))
        throw new HttpError(409, "The graph model changed. Review a new extraction plan instead of resuming this run.");
      if (meta.updateLease && meta.updateLease.id !== id) {
        const reserved = await ctx.store.runs.get(projectId, meta.updateLease.id);
        if ((reserved && ACTIVE.has(reserved.status)) || (!reserved && new Date(meta.updateLease.expiresAt) > ctx.now()))
          throw new HttpError(409, "A newer corpus update is starting or running.");
      }
      try {
        await ctx.store.projects.compareAndSwapSettings(
          projectId,
          project.settings,
          {
            ...project.settings,
            corpus: { ...meta, version: meta.version + 1, updateLease: { id, expiresAt: iso(new Date(ctx.now().getTime() + 300000)) } },
          },
          iso(ctx.now()),
        );
        break;
      } catch (e) {
        if (!(e instanceof ConflictError) || attempt === 7) throw e;
      }
    }
  }
  const others = (await ctx.store.runs.list(projectId)).find((r) => r.id !== id && ACTIVE.has(r.status));
  if (others) throw new HttpError(409, "Another run is active in this project.");
  const status = run.mode === "interactive" && run.questions.length && !run.qaDone ? "awaiting_answers" : "running";
  let options = run.options;
  const notes = [...run.notes];
  const tokens = options?.tokenization;
  const generation = tokens?.generation;
  if (run.provider === "gemini" && run.error?.includes("hit its output limit") && options && generation && tokens) {
    const outputTokens = Math.min(
      defaultOutputTokens("gemini"),
      generation.contextTokens - generation.promptReserveTokens - generation.maxTokens,
    );
    if (outputTokens > generation.outputTokens) {
      options = { ...options, tokenization: { ...tokens, generation: { ...generation, outputTokens } } };
      notes.push(
        `Retry recovery: raised Gemini's total output reserve from ${generation.outputTokens} to ${outputTokens} tokens (including reasoning). Topic requests are automatically batched; saved checkpoints are preserved.`,
      );
    }
  }
  const next = await ctx.store.runs.update(
    projectId,
    id,
    {
      status,
      options,
      notes,
      attempts: 0,
      error: undefined,
      updatedAt: iso(ctx.now()),
    },
    [run.status],
  );
  ctx.log.info("run.retried", { requestId: ctx.requestId, projectId, runId: id });
  return toView(next, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
}

export async function answerQuestions(
  ctx: ServiceCtx,
  projectId: string,
  id: string,
  answers: Record<string, string>,
  finish: boolean,
): Promise<RunView> {
  const run = await requireRun(ctx, projectId, id);
  if (run.status !== "awaiting_answers") throw new HttpError(409, "This run is not waiting for answers.");
  const answered = run.questions
    .map((q) => ({
      question: q.text,
      answer: String(answers?.[q.id] ?? "")
        .trim()
        .slice(0, 4000),
    }))
    .filter((c) => c.answer.length > 0);
  const clarifications = [...run.clarifications, ...answered];
  // Finishing (or answering nothing) ends the Q&A loop; otherwise ask another round.
  const done = finish || answered.length === 0;
  const next = await ctx.store.runs.update(projectId, id, {
    status: "running",
    clarifications,
    questions: [],
    qaDone: done,
    qaRound: done ? run.qaRound : run.qaRound + 1,
    updatedAt: iso(ctx.now()),
  });
  return toView(next, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
}

export { ACTIVE as ACTIVE_RUN_STATES };

/** Pause is durable; an in-flight step can finish checkpointing but no next step is dispatched. */
export async function pauseRun(ctx: ServiceCtx, projectId: string, id: string): Promise<RunView> {
  const run = await requireRun(ctx, projectId, id);
  if (run.status === "paused") return toView(run, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
  if (!["queued", "running"].includes(run.status)) throw new HttpError(409, "This run cannot be paused.");
  const next = await ctx.store.runs.update(projectId, id, { status: "paused", updatedAt: iso(ctx.now()) }, ["queued", "running"]);
  return toView(next, await ctx.store.runs.checkpoints(projectId, id), ctx.now());
}
