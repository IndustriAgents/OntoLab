// End-to-end document extraction on the two published SciER test splits.
import "dotenv/config";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { ctxFor, drive } from "../harness.ts";
import * as documents from "../../server/services/documents.ts";
import * as projects from "../../server/services/projects.ts";
import * as revisions from "../../server/services/revisions.ts";
import * as runs from "../../server/services/runs.ts";
import { stopSparqlPool } from "../../server/services/sparqlPool.ts";
import { resolveModel } from "../../server/providers.ts";
import { callStructured } from "../../server/structured.ts";
import { parseTBox } from "../../src/lib/ontology/tboxParser.ts";
import { EMBEDDINGS_BACKEND, NLI_BACKEND } from "../../server/config.ts";
import type { ABoxResult } from "../../src/types/abox.ts";

const { values } = parseArgs({
  options: {
    root: { type: "string", default: "eval/results/scier" },
    provider: { type: "string", default: "claude-cli" },
    model: { type: "string", default: "haiku" },
    arm: { type: "string", default: "ontolab" },
    trial: { type: "string", default: "trial-1" },
    yes: { type: "boolean" },
    "save-mentions": { type: "boolean" },
    shard: { type: "string", default: "1/1" },
  },
});
const { root, trial, arm } = values;
const [worker, workers] = values.shard.split("/").map(Number);
if (!/^\d+\/\d+$/.test(values.shard) || worker < 1 || worker > workers || workers > 16)
  throw new Error("Use --shard N/M with 1 <= N <= M <= 16");
if (!["ontolab", "direct"].includes(arm) || !/^[a-zA-Z0-9][\w-]*$/.test(trial)) throw new Error("Invalid arm or trial");
const dataset = JSON.parse(await readFile(join(root, "dataset.json"), "utf8"));
const types: string[] = dataset.types,
  relations: string[] = dataset.relations;
const options = { reuseCache: false, incremental: false };
const chunking = { method: "paragraph" as const, maxChars: 6000, overlap: 0.12 };
const schema = [
  "@prefix s: <https://example.org/scier#> .",
  "@prefix owl: <http://www.w3.org/2002/07/owl#> .",
  "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
  ...types.map((t) => `s:${t} a owl:Class ; rdfs:label "${t}" .`),
  ...relations.map((r) => `s:${r} a owl:ObjectProperty ; rdfs:label "${r}" .`),
].join("\n");
const tbox = parseTBox(schema);
const label = new Map([...tbox.classes, ...tbox.objectProps].map((p) => [p.uri, p.label ?? p.uri]));
const schemaHash = (s: string) => createHash("sha256").update(s).digest("hex");
const cases: { split: string; id: string; text: string }[] = [];
for (const split of ["test", "test_ood"]) {
  const files = (await readdir(join(root, "inputs", split))).filter((f) => f.endsWith(".json")).sort();
  if (files.length !== (split === "test" ? 10 : 6)) throw new Error("Incomplete dataset");
  for (const file of files) {
    const input = JSON.parse(await readFile(join(root, "inputs", split, file), "utf8"));
    if (file !== input.id + ".json") throw new Error("Mismatched document ID");
    cases.push({ split, id: input.id, text: input.sentences.join("\n\n") });
  }
}
if (!values.yes) {
  console.log(`${arm} / ${values.provider} / ${values.model}: ${cases.length} complete papers; append --yes to run.`);
  process.exit(0);
}
const { provider, model } = resolveModel(values.provider, values.model, { structured: true });
const context = { provider, model };
type Fact = { triple: string[]; quotes: string[] };
function graphFacts(abox: ABoxResult, useMentions = false): Fact[] {
  const types = new Map(abox.individuals.map((e) => [e.id, label.get(e.classUri) ?? e.classUri]));
  const names = new Map(abox.individuals.map((e) => [e.id, `${e.label || e.id}:${label.get(e.classUri) ?? e.classUri}`]));
  const facts: Fact[] = [];
  for (const entity of abox.individuals) {
    if (entity.review?.status === "rejected") continue;
    for (const edge of entity.objectProperties ?? []) {
      if (edge.review?.status === "rejected") continue;
      if (useMentions && edge.evidence?.some((e) => e.mentions)) {
        for (const e of edge.evidence) {
          if (!e.mentions) continue;
          facts.push({
            triple: [
              e.mentions.subject + ":" + types.get(entity.id),
              label.get(edge.propUri) ?? edge.propUri,
              e.mentions.object + ":" + types.get(edge.targetId),
            ],
            quotes: [e.quote],
          });
        }
        continue;
      }
      facts.push({
        triple: [names.get(entity.id)!, label.get(edge.propUri) ?? edge.propUri, names.get(edge.targetId) ?? edge.targetId],
        quotes: (edge.evidence ?? []).map((e) => e.quote),
      });
    }
  }
  return facts;
}
const fields = ["subject", "subjectType", "relation", "object", "objectType", "quote"];
const directSchema = {
  type: "object",
  additionalProperties: false,
  required: ["facts"],
  properties: {
    facts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: fields,
        properties: Object.fromEntries(
          fields.map((f) => [
            f,
            f === "relation"
              ? { type: "string", enum: relations }
              : f.endsWith("Type")
                ? { type: "string", enum: types }
                : { type: "string" },
          ]),
        ),
      },
    },
  },
};
const system =
  "Extract every supported relation between named scientific entities. Use the supplied ontology, preserve the subject-to-object direction, and use entity labels as written. Include a verbatim source quotation for each fact. Return an empty list when there are no supported relations.";
const dir = join(root, trial, arm);
await mkdir(dir, { recursive: true });
const manifest = {
  dataset: dataset.revision,
  inputs: cases.map((c) => [c.split, c.id, schemaHash(c.text)]),
  provider,
  model,
  arm,
  trial,
  chunking,
  workers,
  options,
  embeddings: EMBEDDINGS_BACKEND,
  entailment: NLI_BACKEND,
  schema,
  directPrompt: system,
  productionPrompt: runs.PROMPT_VERSION,
  commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  sourceFiles: Object.fromEntries(
    await Promise.all(
      [
        "server/extract.ts",
        "server/sourceRelations.ts",
        "server/schemas.ts",
        "server/prompts.ts",
        "server/services/runs.ts",
        "server/services/evidence.ts",
        "server/services/quoteRepair.ts",
        "server/validation.ts",
        "src/lib/ontology/aboxMerge.ts",
      ].map(async (path) => [path, schemaHash(await readFile(path, "utf8"))]),
    ),
  ),
  saveMentions: !!values["save-mentions"],
  runnerSha256: schemaHash(await readFile(new URL(import.meta.url), "utf8")),
};
const serialized = JSON.stringify(manifest, null, 2) + "\n";
const manifestFile = join(dir, "run.json");
try {
  await writeFile(manifestFile, serialized, { flag: "wx" });
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "EEXIST" || (await readFile(manifestFile, "utf8")) !== serialized)
    throw new Error("Run configuration changed. Select a fresh --trial.", { cause: e });
}
try {
  for (const [index, c] of cases.entries()) {
    if (index % workers !== worker - 1) continue;
    const dest = join(dir, c.split);
    await mkdir(dest, { recursive: true });
    const file = join(dest, c.id + ".json");
    try {
      await readFile(file);
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const started = Date.now();
    const dataDir = await mkdtemp(join(tmpdir(), "scier-project-"));
    const ctx = ctxFor(dataDir);
    console.log(arm, c.split, c.id);
    let result;
    let mentionFacts: Fact[] = [];
    try {
      const project = await projects.createProject(ctx, {
        name: "SciER " + c.id,
        purpose: "Build a graph of scientific methods, tasks and datasets.",
        scope: "Relations supported by this paper.",
      });
      const doc = await documents.uploadDocument(ctx, project.id, c.id + ".txt", Buffer.from(c.text), { chunking });
      if (!doc.chunkCount) throw new Error("Upload produced no text chunks");
      if (arm === "ontolab") {
        const rev = await revisions.createRevision(ctx, project.id, {
          content: { modules: [{ id: "scier", name: "SciER", turtle: schema }], abox: null, baseIri: "" },
          source: "import",
          summary: "SciER task vocabulary",
        });
        await revisions.commitRevision(ctx, project.id, rev.id);
        const queued = await runs.createRun(ctx, project.id, {
          ...context,
          kind: "extraction",
          mode: "automatic",
          documentIds: [doc.id],
          options,
        });
        const run = await drive(ctx, project.id, queued.id);
        if (run.status !== "ready_for_review" || !run.resultRevisionId) throw new Error(`${run.status}: ${run.error ?? ""}`);
        const draft = await revisions.requireRevision(ctx, project.id, run.resultRevisionId);
        if (!draft.content.abox) throw new Error("Ready revision has no assertion graph");
        if (values["save-mentions"]) mentionFacts = graphFacts(draft.content.abox, true);
        result = {
          status: "ok",
          facts: graphFacts(draft.content.abox),
          usage: run.usage,
          cost: run.cost,
          steps: run.steps.length,
          options: run.options,
          config: run.config,
          documentChunks: doc.chunkCount,
        };
      } else {
        const chunks = (await ctx.store.documents.chunks(project.id, [doc.id])).sort((a, b) => a.ordinal - b.ordinal);
        const facts: Fact[] = [];
        const usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0 };
        for (const chunk of chunks) {
          const res = await callStructured({
            ...context,
            system,
            lead: "Extract facts from the passage.",
            schema: directSchema,
            extra: schema,
            docs: [{ name: c.id, text: chunk.text }],
            toolName: "emit_facts",
            toolDesc: "Emit typed relations with source evidence.",
          });
          if (!Array.isArray(res.data.facts)) throw new Error("Invalid direct response");
          for (const row of res.data.facts) {
            if (!fields.every((f) => typeof row?.[f] === "string" && row[f].trim())) throw new Error("Malformed direct fact");
            facts.push({
              triple: [row.subject + ":" + row.subjectType, row.relation, row.object + ":" + row.objectType],
              quotes: [row.quote],
            });
          }
          usage.inputTokens += res.usage.input_tokens;
          usage.outputTokens += res.usage.output_tokens;
          usage.cacheReadInputTokens += res.usage.cache_read_input_tokens ?? 0;
        }
        result = { status: "ok", facts, usage, documentChunks: chunks.length };
      }
    } catch (e) {
      result = { status: "failed", error: e instanceof Error ? e.message : String(e), facts: [] };
    }
    if (arm === "ontolab" && values["save-mentions"]) {
      const projectionDir = join(root, trial, "mentions", c.split);
      await mkdir(projectionDir, { recursive: true });
      const projection = join(projectionDir, c.id + ".json");
      await writeFile(projection + ".tmp", JSON.stringify({ status: result.status, id: c.id, facts: mentionFacts }) + "\n");
      await rename(projection + ".tmp", projection);
    }
    await writeFile(file + ".tmp", JSON.stringify({ ...result, id: c.id, elapsedMs: Date.now() - started }, null, 2) + "\n");
    await rename(file + ".tmp", file);
    if (result.status === "failed") console.error("Document failed", c.id, result.error);
  }
} finally {
  await stopSparqlPool();
}
