// Three-case extraction pilot. Run from the repository root.
import "dotenv/config";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { parseTBox } from "../../../shared/ontology/tboxParser.ts";
import { extractABox } from "../../../server/modules/extraction/extract.ts";
import { resolveModel } from "../../../server/integrations/llm/index.ts";
import { callStructured, type Usage } from "../../../server/integrations/llm/structured.ts";
import { prf } from "../metrics.ts";

const revision = "50a3d255371b8817cdff70fd88459ac82b339cfe";
const base = `https://raw.githubusercontent.com/cenguix/Text2KGBench/${revision}/data/wikidata_tekgen/`;
const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "claude-cli" },
    model: { type: "string", default: "haiku" },
    yes: { type: "boolean", default: false },
  },
});
if (!values.yes) {
  console.log(`Three verified music sentences × two methods using ${values.provider}/${values.model}. Pass --yes to run.`);
  process.exit(0);
}
const { provider, model } = resolveModel(values.provider, values.model, { structured: true });
const ctx = { provider, model };
type Triple = [string, string, string];
type Case = { id: string; sent: string };
type Reference = Case & { triples: { sub: string; rel: string; obj: string }[] };
type Prediction = { triples: Triple[]; usage: Usage };
type Method = "ontolab" | "direct";
const methods: Method[] = ["ontolab", "direct"];

async function download(file: string) {
  const res = await fetch(base + file, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return res.text();
}
function byId<T extends Case>(jsonl: string) {
  const rows = new Map<string, T>();
  for (const line of jsonl.trim().split(/\r?\n/)) {
    const row: T = JSON.parse(line);
    if (!row.id || rows.has(row.id)) throw new Error(`Invalid or duplicated ID: ${row.id}`);
    rows.set(row.id, row);
  }
  return rows;
}
const [schema, test, selected, reference] = await Promise.all([
  download("ontologies/owl/ont_2_music.ttl"),
  download("test/ont_2_music_test.jsonl"),
  download("manually_verified_sentences/selected_ont_2_music.txt"),
  download("ground_truth/ont_2_music_ground_truth.jsonl"),
]);
const inputs = byId<Case>(test);
const references = byId<Reference>(reference);
const ids = selected.trim().split(/\s+/).slice(0, 3);
if (new Set(ids).size !== 3) throw new Error("Expected three distinct pilot cases");
for (const id of ids) {
  if (!inputs.has(id) || inputs.get(id)!.sent !== references.get(id)?.sent) throw new Error(`Unmatched pilot case: ${id}`);
}
const tbox = parseTBox(schema);
const properties = new Map([...tbox.objectProps, ...tbox.dataProps].map((p) => [p.uri, p.label ?? p.uri]));

async function predict(method: Method, input: Case): Promise<Prediction> {
  const docs = [{ name: input.id, text: input.sent }];
  if (method === "ontolab") {
    const { abox, usage } = await extractABox({ documents: docs, tbox }, ctx);
    const names = new Map(abox.individuals.map((i) => [i.id, i.label || i.id]));
    const triples: Triple[] = [];
    for (const entity of abox.individuals) {
      const subject = names.get(entity.id)!;
      for (const p of entity.objectProperties ?? [])
        triples.push([subject, properties.get(p.propUri) ?? p.propUri, names.get(p.targetId) ?? p.targetId]);
      for (const p of entity.dataProperties ?? []) triples.push([subject, properties.get(p.propUri) ?? p.propUri, p.value]);
    }
    return { triples, usage };
  }
  const { data, usage } = await callStructured({
    ...ctx,
    docs,
    system:
      "Extract every relationship supported by the sentence and the supplied music ontology. Use the ontology's property labels and the entity names as written. Preserve direction. Return an empty list if no relationship is supported.",
    extra: schema,
    lead: "Extract triples from the source sentence.",
    toolName: "emit_triples",
    toolDesc: "Return the extracted facts.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["triples"],
      properties: {
        triples: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["subject", "predicate", "object"],
            properties: { subject: { type: "string" }, predicate: { type: "string" }, object: { type: "string" } },
          },
        },
      },
    },
  });
  if (!Array.isArray(data.triples)) throw new Error("Expected an array of triples");
  const triples: Triple[] = data.triples.map((row) => {
    if (!row || ![row.subject, row.predicate, row.object].every((v) => typeof v === "string")) throw new Error("Invalid predicted triple");
    return [row.subject, row.predicate, row.object];
  });
  return { triples, usage };
}
function keys(triples: Triple[]) {
  return new Set(triples.map((triple) => JSON.stringify(triple.map((term) => term.toLowerCase().replace(/[_\s]+/g, "")))));
}
await mkdir("research/eval/results", { recursive: true });
const dir = await mkdtemp("research/eval/results/text2kgbench-music-");
const save = (name: string, value: unknown) => writeFile(join(dir, name), JSON.stringify(value, null, 2) + "\n");
await save("run.json", {
  revision,
  commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  started: new Date().toISOString(),
  provider,
  model,
  ids,
  methods,
  scoring: "micro, all predicted triples, within sentence",
});
console.log(`Writing to ${dir}`);
const totals = { ontolab: { tp: 0, predicted: 0, gold: 0 }, direct: { tp: 0, predicted: 0, gold: 0 } };
for (const id of ids) {
  const input = inputs.get(id)!;
  const gold: Triple[] = references.get(id)!.triples.map((row) => [row.sub, row.rel, row.obj]);
  const expected = keys(gold);
  for (const method of methods) {
    console.log(`${method} ${id}`);
    const start = Date.now();
    const prediction = await predict(method, input);
    const found = keys(prediction.triples);
    const tp = [...found].filter((k) => expected.has(k)).length;
    totals[method].tp += tp;
    totals[method].predicted += found.size;
    totals[method].gold += expected.size;
    await save(`${id}-${method}.json`, {
      id,
      method,
      ...prediction,
      gold,
      elapsedMs: Date.now() - start,
      score: prf(tp, found.size, expected.size),
    });
  }
}
const summary = Object.fromEntries(
  methods.map((method) => {
    const { tp, predicted, gold } = totals[method];
    return [method, prf(tp, predicted, gold)];
  }),
);
await save("scores.json", summary);
console.table(summary);
