import "dotenv/config";
import { readFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { FACT_ACCEPT_THRESHOLD, MODEL_CACHE_DIR, NLI_LOCAL_MODEL, nliReviewThreshold } from "../../../server/config.ts";
import { repairSourceQuotes } from "../archived/quoteRepair.ts";
import { resolveEvidence } from "../../../server/modules/evidence/evidence.ts";
import { contextAround, verifyAbox } from "../../../server/modules/review/verification.ts";
import { localScorer, premiseWindows } from "../../../server/ml/nli.ts";
import type { ABoxResult } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { usageTrace } from "./luna-usage.ts";

type Triple = [string, string, string];
const [stage, run = "research/eval/results/autore-evidence", ...requested] = process.argv.slice(2);
if (!["locate", "locate-panel", "verify"].includes(stage)) throw new Error("Specify locate, locate-panel or verify");
const panel = "research/benchmarks/releases/luna-pair-retrieval";
const root = "research/eval/results/redocred-retrieval";
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const custom = stage === "locate-panel";
const { sample }: { sample: string[] } = await json(join(custom ? run : panel, "manifest.json"));
const autore: Record<string, { triples: Triple[] }> = custom
  ? await json(join(run, "claims.json"))
  : JSON.parse(gunzipSync(await readFile(join(panel, "outputs.json.gz"))).toString()).autore;
const docs: { id: string; title: string; text: string }[] = await json(join(root, "inputs.json"));
const terms: Record<string, { name: string; desc: string }> = await json(join(root, "properties.json"));
const prefix = "http://www.wikidata.org/prop/direct/";
const schema: TBoxModel = {
  baseIri: prefix,
  prefixes: {},
  classes: [],
  dataProps: [],
  subClassOf: {},
  objectProps: Object.entries(terms).map(([id, t]) => ({
    uri: prefix + id,
    label: t.name,
    comment: t.desc,
    kind: "object",
    domain: [],
    range: [],
  })),
};
const propertyLabels = new Map(schema.objectProps.map((p) => [p.uri, p.label!]));
const ids = requested.length ? requested : sample;
if (
  !ids.every((id) => sample.includes(id)) ||
  (!custom &&
    (localScorer.id !== "local-Xenova/nli-deberta-v3-xsmall" || nliReviewThreshold("local") !== 0.35 || FACT_ACCEPT_THRESHOLD !== 0.8))
)
  throw new Error("Unexpected panel or checker configuration");
// Replay the same tokenizer and premise windows to count local, non-padding input.
const tokenizer =
  stage === "verify"
    ? await (async () => {
        const { AutoTokenizer, env } = await import("@huggingface/transformers");
        env.cacheDir = MODEL_CACHE_DIR;
        return AutoTokenizer.from_pretrained(NLI_LOCAL_MODEL);
      })()
    : undefined;
const receiptStage = custom ? "locate" : stage;
await mkdir(join(run, receiptStage), { recursive: true });
for (const id of ids) {
  const file = join(run, receiptStage, id + ".json");
  try {
    await readFile(file);
    continue;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const doc = docs.find((d) => d.id === id)!;
  const triples = autore[id].triples;
  const started = performance.now();
  let record;
  if (stage !== "verify") {
    const graph: ABoxResult = {
      individuals: triples.flatMap(([subject, property, object], i) => [
        { id: "s" + i, label: subject, classUri: "", objectProperties: [{ propUri: prefix + property, targetId: "o" + i }] },
        { id: "o" + i, label: object, classUri: "" },
      ]),
    };
    const meter = usageTrace();
    const result = await repairSourceQuotes(
      graph,
      [{ name: doc.title, text: doc.text }],
      { provider: "codex-cli", model: "gpt-6-luna", ...meter },
      { propertyLabels },
    );
    record = { id, triples, graph: result.abox, calls: meter.calls, usage: result.usage, notes: result.notes };
  } else {
    const prior = await json(join(run, "locate", id + ".json"));
    if (JSON.stringify(prior.triples) !== JSON.stringify(triples)) throw new Error("Candidate mismatch");
    const located = resolveEvidence(prior.graph, { documentId: id, chunk: null, documentText: doc.text });
    const result = await verifyAbox(located, schema, localScorer, {
      context: (r) => (r.start != null && r.end != null ? contextAround(doc.text, r.start, r.end) : null),
    });
    const rows = triples.map((triple, i) => {
      const ref = result.abox.individuals[2 * i].objectProperties![0].evidence?.[0];
      const exactStart = ref ? doc.text.indexOf(ref.quote) : -1;
      if (
        ref &&
        (ref.status !== "verified" ||
          ref.start == null ||
          ref.end == null ||
          exactStart < 0 ||
          !ref.check ||
          !Number.isFinite(ref.confidence))
      )
        throw new Error("Invalid evidence for " + id + "/" + i);
      return { triple, evidence: ref ?? null, exactSpan: ref ? [exactStart, exactStart + ref.quote.length] : null };
    });
    if (rows.filter((r) => r.evidence).length !== result.scored) throw new Error("Incomplete entailment scoring");
    const verifierMs = Math.round(performance.now() - started);
    let localInputTokens = 0;
    for (const { evidence } of rows) {
      if (!evidence?.check) continue;
      const { premise, hypothesis } = evidence.check;
      for (const window of premiseWindows(premise)) {
        const input = tokenizer!(window, { text_pair: hypothesis.slice(0, 500), truncation: true });
        localInputTokens += input.input_ids.size;
      }
    }
    record = { id, rows, calls: prior.calls, usage: prior.usage, locatorMs: prior.elapsedMs, verifierMs, localInputTokens };
  }
  await writeFile(file + ".tmp", JSON.stringify({ ...record, elapsedMs: Math.round(performance.now() - started) }) + "\n");
  await rename(file + ".tmp", file);
}
