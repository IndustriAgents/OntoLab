// Fixed-schema extraction ablation. The runner reads text and schema only.
import "dotenv/config";
import { targetedRelationReview } from "../archived/targetedRelationReview.ts";
import { usageTrace } from "./luna-usage.ts";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { assembleSourceRelations } from "../../../server/modules/extraction/sourceRelations.ts";
import { addBiographyDates } from "../archived/biographyDates.ts";
import { extractABox } from "../archived/extract.ts";
import { getEmbedder } from "../../../server/ml/embeddings.ts";
import { retrieveSchema, subTBox } from "../../../server/modules/extraction/schemaRetrieval.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";

const { values } = parseArgs({
  options: {
    root: { type: "string", default: "research/eval/results/redocred-retrieval" },
    "replay-raw": { type: "string" },
    "review-benchmark": { type: "boolean" },
    "source-fixes": { type: "boolean" },
    "usage-trace": { type: "boolean" },
    "compact-relations": { type: "boolean" },
    "pair-review": { type: "boolean" },
    "targeted-review": { type: "boolean" },
    "coverage-prompt": { type: "boolean" },
    "validate-dates": { type: "boolean" },
    trace: { type: "boolean" },
    select: { type: "boolean" },
    model: { type: "string" },
    mode: { type: "string" },
    document: { type: "string", multiple: true },
    yes: { type: "boolean" },
  },
});
const root = values.root;
const load = async (name: string) => JSON.parse(await readFile(join(root, name), "utf8"));
const save = async (path: string, value: unknown) => {
  await writeFile(path + ".tmp", JSON.stringify(value) + "\n");
  await rename(path + ".tmp", path);
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
interface Term {
  name: string;
  desc: string;
  domain: string[];
  range: string[];
}
const terms: Record<string, Term> = await load("properties.json");
const docs: { id: string; title: string; text: string }[] = await load("inputs.json");
const manifest: { sample: string[]; k: number; sha256: Record<string, string> } = await load("manifest.json");
const prefix = "http://www.wikidata.org/prop/direct/";
const classPrefix = "urn:docred:class:";
const classes = { PER: "person", LOC: "location", ORG: "organization", MISC: "miscellaneous entity", TIME: "time", NUM: "number" };
const schema: TBoxModel = {
  prefixes: { wdt: prefix },
  baseIri: prefix,
  subClassOf: {},
  dataProps: [],
  classes: Object.entries(classes).map(([id, label]) => ({ uri: classPrefix + id, label })),
  objectProps: Object.entries(terms).map(([id, t]) => ({
    uri: prefix + id,
    label: t.name,
    comment: t.desc,
    kind: "object",
    domain: t.domain.map((c) => classPrefix + c),
    range: t.range.map((c) => classPrefix + c),
  })),
};
const classUris = new Set(schema.classes.map((c) => c.uri));
const pids = Object.keys(terms);
const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const labels = new Map(pids.map((id) => [id, new Set(tokens(terms[id].name))]));
const idf = new Map<string, number>();
for (const words of labels.values()) for (const word of words) idf.set(word, (idf.get(word) ?? 0) + 1);
for (const [word, n] of idf) idf.set(word, Math.log(1 + (pids.length - n + 0.5) / (n + 0.5)));
function nameRank(text: string, title: string) {
  const words = tokens(text),
    present = new Set(words),
    phrase = " " + words.join(" ") + " ";
  const scores = pids.map((id) => {
    const label = [...labels.get(id)!];
    const overlap = label.reduce((sum, w) => sum + (present.has(w) ? idf.get(w)! : 0), 0);
    return {
      id,
      score: overlap / Math.sqrt(Math.max(1, label.length)) + (phrase.includes(" " + tokens(terms[id].name).join(" ") + " ") ? 1 : 0),
      tie: digest(title + "|" + id),
    };
  });
  return scores
    .sort((a, b) => b.score - a.score || a.tie.localeCompare(b.tie))
    .slice(0, manifest.k)
    .map((x) => x.id);
}
type Selection = Record<string, Record<string, string[]>>;
if (values.select) {
  const embedder = getEmbedder({ backend: "local" })!;
  const selected: Selection = {};
  for (const d of docs) {
    const retrieval = await retrieveSchema(schema, d.text, embedder, manifest.sha256.properties, { k: manifest.k });
    if (embedder.backend !== "local" || retrieval.full) throw new Error("Local embedding retrieval was unavailable");
    const rows = retrieval.technical!.rows.filter((r) => String(r.term).startsWith(prefix));
    const top = (field: string) =>
      [...rows]
        .sort(
          (a, b) =>
            Number(b[field]) - Number(a[field]) ||
            pids.indexOf(String(a.term).slice(prefix.length)) - pids.indexOf(String(b.term).slice(prefix.length)),
        )
        .slice(0, manifest.k)
        .map((r) => String(r.term).slice(prefix.length));
    selected[d.id] = {
      embedding: top("score"),
      cosine: top("maxCosine"),
      name: nameRank(d.text, d.title),
      full: pids,
      production: retrieval.tbox.objectProps.map((p) => p.uri.slice(prefix.length)),
    };
    if (Object.keys(selected).length % 100 === 0) console.log("Selected properties for", Object.keys(selected).length, "documents");
  }
  await save(join(root, "selection-meta.json"), { embedder: embedder.id });
  await save(join(root, "selection.json"), selected);
  console.log("Embedding backend", embedder.id);
} else {
  const { model, mode } = values;
  if (!model || !["haiku", "luna"].includes(model) || !mode || !["embedding", "name", "full"].includes(mode))
    throw new Error("Specify --model haiku|luna and --mode embedding|name|full");
  const replayDir = values["replay-raw"];
  const replayFiles = replayDir ? new Set(await readdir(join(replayDir, model, mode))) : undefined;
  const ids = values.document ?? manifest.sample.filter((id) => !replayFiles || replayFiles.has(id + ".json"));
  if (new Set(ids).size !== ids.length || !ids.every((id) => manifest.sample.includes(id)))
    throw new Error("Requested document IDs must be unique members of the fixed sample");
  if (!values.yes && !values["replay-raw"]) {
    console.log("Planned document runs", ids.length);
    process.exit(0);
  }
  const context =
    model === "haiku" ? { provider: "claude-cli" as const, model: "haiku" } : { provider: "codex-cli" as const, model: "gpt-6-luna" };
  const selection: Selection = await load("selection.json");
  const dest = values["pair-review"] ? join(root, "pair-review", model, mode) : values["targeted-review"] ? join(root, "targeted-review", model, mode) : values["validate-dates"] ? join(root, "validate-dates", model, mode) : values["source-fixes"] ? join(root, "source-fixes", model, mode) : values["review-benchmark"] ? join(root, "review-benchmark", model, mode) : values["replay-raw"] ? join(root, "span-replay", model, mode) : values.trace ? join(root, "trace", model, mode) : join(root, model, mode);
  await mkdir(dest, { recursive: true });
  for (const id of ids) {
    const doc = docs.find((d) => d.id === id)!;
    const file = join(dest, id + ".json");
    try {
      await readFile(file);
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const selected = subTBox(schema, classUris, new Set(selection[id][mode].map((p) => prefix + p)));
    if (values["targeted-review"] || values["pair-review"]) {
      const prior = await load(join("source-fixes", model, mode, id + ".json"));
      if (prior.status !== "ok" || !prior.abox) throw new Error("Missing completed first pass for " + id);
      const meter = usageTrace();
      const embedder = getEmbedder({ backend: "local" })!;
      const result = await targetedRelationReview(prior.abox, selected, { name: doc.title, text: doc.text }, embedder, { ...context, onUsage: meter.onUsage }, values["pair-review"] ? "pair" : "document");
      if (embedder.backend !== "local") throw new Error("Local ontology embedder unavailable");
      await save(file, { ...result, calls: meter.calls });
      continue;
    }
    if (values["validate-dates"]) {
      const prior = JSON.parse(await readFile(join(root, "review-benchmark", model, mode, id + ".json"), "utf8"));
      if (prior.status !== "ok") throw new Error("Missing baseline for " + id);
      addBiographyDates(prior.abox, selected, doc.text);
      await save(file, { abox: prior.abox });
      continue;
    }
    if (values["replay-raw"]) {
      const prior = JSON.parse(await readFile(join(values["replay-raw"], model, mode, id + ".json"), "utf8"));
      const raw = prior.stages.raw;
      const assembled = assembleSourceRelations(raw.individuals, raw.relations, selected, [{ name: doc.title, text: doc.text }]);
      await save(file, { before: prior.stages.assembled, after: assembled.individuals });
      continue;
    }
    const started = Date.now();
    try {
      const meter = values["usage-trace"] ? usageTrace() : undefined;
      const stages: Record<string, unknown> = {};
      const result = await extractABox(
        {
          tbox: selected,
          documents: [{ name: doc.title, text: doc.text }],
          style: "tree",
          proposeTerms: false,
          requireEvidence: true,
          reviewAssertions: true,
          reviewRelationPairs: !values["review-benchmark"],
          sourceFixes: Boolean(values["source-fixes"]),
          compactRelations: Boolean(values["compact-relations"]),
          relationCoveragePrompt: Boolean(values["coverage-prompt"]),
        },
        { ...context, onUsage: meter?.onUsage },
        values.trace || values["source-fixes"] ? (stage, payload) => {
          if (values.trace || stage === "beforeSourceFixes" || stage === "withDates") stages[stage] = structuredClone(payload);
        } : undefined,
      );
      const nodes = new Map(result.abox.individuals.map((i) => [i.id, i]));
      const unique = new Map<string, string[]>();
      for (const n of nodes.values())
        for (const e of n.objectProperties ?? []) {
          const target = nodes.get(e.targetId)!;
          for (const ref of e.evidence?.length ? e.evidence : [undefined]) {
            const t = [
              ref?.mentions?.subject ?? n.label ?? n.id,
              e.propUri.slice(prefix.length),
              ref?.mentions?.object ?? target.label ?? target.id,
            ];
            unique.set(JSON.stringify(t), t);
          }
        }
      await save(file, { status: "ok", triples: [...unique.values()], ...(values["review-benchmark"] ? { abox: result.abox } : {}), ...(values.trace || values["source-fixes"] ? { stages, notes: result.notes } : {}), ...(meter ? { calls: meter.calls } : {}), usage: result.usage, elapsedMs: Date.now() - started });
    } catch (e) {
      await save(file, {
        status: "failed",
        triples: [],
        error: e instanceof Error ? e.message : String(e),
        elapsedMs: Date.now() - started,
      });
    }
    console.log(model, mode, id);
  }
}
