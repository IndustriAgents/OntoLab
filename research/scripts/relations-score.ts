import { baselinePrompt } from "./relations-baseline.ts";
import { existsSync, writeFileSync } from "node:fs";
import { groundLinks, type Link, type LinkRules } from "../../server/modules/evidence/linkedClaims.ts";
import { supportedImplications, resolveReview } from "../../server/modules/extraction/relationCandidates.ts";
import { sources, generate, plans, overflow, request, packet, reviewMinimum } from "./relations-review.ts";
import { model } from "./luna-trial-cli.ts";
import { root, schema, frozen, holdout, recovery, docs, read, hash, geographic } from "./relations-config.ts";
import { gzipSync } from "node:zlib";
const replay = !!frozen;

const archive = frozen ?? { sample: hash(JSON.stringify(docs)), runs: {} };
if (docs.length !== 100 || archive.sample !== hash(JSON.stringify(docs))) throw Error("Sample mismatch");
const rules: LinkRules = {
  properties: Object.keys(schema),
  inverse: { P361: "P527", P527: "P361", P710: "P1344", P1344: "P710" },
  chains: [
    ["P131", "P131", "P131"],
    ["P131", "P17", "P17"],
  ],
};
const key = (l: Link) => JSON.stringify(l);
const truth = docs.map((d) => new Set(d.labels.filter((l) => rules.properties.includes(l.r)).map((l) => key([l.h, l.r, l.t]))));
const nonGeo = (id: string) => !geographic.has(JSON.parse(id)[1]);
function report(label: string, rows: Link[][], tokens = 0) {
  if (rows.length !== docs.length) throw Error("Partial run");
  const stats = (domain?: string, nonGeographic = false) => {
    let hits = 0,
      n = 0,
      gold = 0,
      secondary = 0,
      other = 0,
      heads = 0,
      covered = 0;
    rows.forEach((ls, i) => {
      if (domain && docs[i].domain !== domain) return;
      if (nonGeographic) ls = ls.filter((l) => !geographic.has(l[1]));
      const predicted = new Set(ls.map(key));
      const subjects = new Set(ls.map((l) => l[0]));
      const desired = new Set<number>();
      n += predicted.size;
      for (const k of truth[i]) {
        if (nonGeographic && !nonGeo(k)) continue;
        gold++;
        const h = JSON.parse(k)[0];
        desired.add(h);
        if (h !== 0) other++;
        if (predicted.has(k)) {
          hits++;
          if (h !== 0) secondary++;
        }
      }
      heads += desired.size;
      covered += [...desired].filter((h) => subjects.has(h)).length;
    });
    const pct = (n: number, d: number) => +((100 * n) / d).toFixed(2);
    return {
      hits,
      n,
      gold,
      P: pct(hits, n),
      R: pct(hits, gold),
      F1: pct(2 * hits, n + gold),
      secondary: pct(secondary, other),
      subjects: pct(covered, heads),
      tokensPerHit: tokens ? +(tokens / hits).toFixed(2) : undefined,
    };
  };
  const domains = [...new Set(docs.map((d) => d.domain))];
  if (tokens && process.argv.includes("--detail")) {
    for (const property of rules.properties) {
      let matched = 0,
        total = 0,
        n = 0;
      rows.forEach((ls, i) => {
        const ids = new Set(ls.filter((l) => l[1] === property).map(key));
        n += ids.size;
        for (const k of truth[i])
          if (JSON.parse(k)[1] === property) {
            total++;
            if (ids.has(k)) matched++;
          }
      });
      console.log(label, property, { matched, n, total });
    }
  }
  if (recovery) console.log(label, "non-geographic", JSON.stringify(stats(undefined, true)));
  console.log(label, JSON.stringify({ ...stats(), tokens }), tokens ? domains.map((d) => [d, stats(d).P, stats(d).R]) : "");
}
report(
  "pool",
  sources.map((s) => Array.from(generate(s), (c) => c.link)),
);
const blocks = new Map<string, number[][]>();
for (const arm of recovery ? ["A", "B", "C", "D", "E", "F", "G", "H"] : ["A", "B", "C", "D", "E"]) {
  const selected = ["D", "E", "F", "G", "H"].includes(arm) ? plans(arm === "H" ? "G" : arm) : null;
  if (selected)
    report(
      arm + " shortlist",
      selected.map((p) => [...p.local, ...p.review].map((c) => c.link)),
    );
  if ((arm === "E" || arm === "F") && selected)
    report(
      arm + " local",
      selected.map((p) => p.local.map((c) => c.link)),
    );
  if (arm === "E" && selected)
    report(
      "same floor without verification",
      selected.map((p) => [...p.local, ...p.review.filter((c) => c.score >= (holdout ? reviewMinimum : 0.3))].map((c) => c.link)),
    );
  const rows: Link[][] = [];
  let tokens = 0,
    rejected = 0;
  const unfiltered: Link[][] = [];
  for (let i = 0; i < 100; i += selected ? 20 : 10) {
    const id = (arm === "G" || arm === "H" ? "F" : arm === "A" ? "ten" : selected ? arm : "linked") + i;
    const run = archive.runs[id] ?? (replay ? null : read(id));
    if (run?.model !== model || !run.usage) throw Error("Missing " + id);
    archive.runs[id] = run;
    tokens += run.usage.input_tokens + run.usage.output_tokens;
    const firstId = id + "-first";
    if (selected && (archive.runs[firstId] || (!replay && existsSync(root + firstId + ".json")))) {
      const first = archive.runs[firstId] ?? read(firstId);
      archive.runs[firstId] = first;
      tokens += first.usage.input_tokens + first.usage.output_tokens;
    }
    if (selected) {
      const batch = selected.slice(i, i + 20);
      if (hash(request(i, batch)) !== run.hash) throw Error("Stale verification " + id);
      const review = holdout ? packet(i, batch).resolve(run.text) : resolveReview(batch, run.text, arm === "D" ? 0 : 0.3);
      rejected += review.rejected.length;
      for (const { local, verified, suggestions } of review.documents) {
        unfiltered.push([...local, ...verified, ...suggestions].map((c) => c.link));
        rows.push([...local, ...verified].map((c) => c.link));
      }
    } else {
      if (hash(baselinePrompt(i, arm !== "A")) !== run.hash) throw Error("Stale baseline " + id);
      const result = JSON.parse(run.text);
      for (let j = 0; j < 10; j++) rows.push(result[j].map(([h, r, t]: Link) => [h, "P" + String(r).replace(/^P/, ""), t]));
    }
  }
  if (arm === "E" || arm === "F") report(arm + (holdout ? " before inference" : " ungated"), unfiltered);
  if (arm === "H") {
    const job = overflow();
    const run = archive.runs.overflow ?? (replay ? null : read("overflow"));
    if (!job || run?.model !== model || run.hash !== hash(job.prompt)) throw Error("Invalid overflow");
    archive.runs.overflow = run;
    tokens += run.usage.input_tokens + run.usage.output_tokens;
    const pass = job.resolve(run.text);
    pass.documents.forEach(({ verified }, i) => rows[i].push(...verified.map((c) => c.link)));
    rejected += pass.rejected.length;
    console.log(
      "overflow",
      job.count,
      pass.documents.reduce((n, d) => n + d.verified.length, 0),
    );
  }
  console.log("invalid IDs", rejected);
  let inferred = 0,
    correctInferred = 0;
  const predictions = rows.map((ls, i) => {
    if (arm === "A" || arm === "D") return ls;
    const s = sources[i];
    // These three directions had complete inverse coverage on the training split.
    const calibrated: Record<string, string> = arm === "F" ? { P361: "P527", P710: "P1344", P1344: "P710" } : {};
    const grounded = groundLinks(s, ls, arm === "B" ? rules : { ...rules, inverse: calibrated }).facts.map((f) => f.link);
    if (arm !== "B")
      grounded.push(
        ...supportedImplications(s, grounded, [{ head: "LOC", tail: "LOC", from: "P17", to: "P131", matches: 58, observations: 60 }]).map(
          (f) => f.link,
        ),
      );
    const initial = new Set(ls.map(key));
    for (const l of grounded)
      if (!initial.has(key(l))) {
        inferred++;
        if (truth[i].has(key(l))) correctInferred++;
      }
    return grounded;
  });
  console.log("derived", inferred, "correct", correctInferred);
  report(arm, predictions, tokens);
  // Preserve shared call boundaries across the ten- and twenty-document batches.
  blocks.set(
    arm,
    Array.from({ length: 5 }, (_, k) => {
      let n = 0,
        hits = 0,
        gold = 0;
      for (let i = k * 20; i < (k + 1) * 20; i++) {
        const predicted = new Set(predictions[i].map(key).filter((id) => !recovery || nonGeo(id)));
        n += predicted.size;
        for (const id of truth[i]) {
          if (recovery && !nonGeo(id)) continue;
          gold++;
          if (predicted.has(id)) hits++;
        }
      }
      return [hits, n, gold];
    }),
  );
}
if (!replay) {
  archive.profile = read("profile");
  if (recovery) archive.calibrated = read("calibrated");
  archive.scores = read("scores");
  archive.scores.rows = archive.scores.rows.map((row: number[][]) => row.filter((c) => c[3] >= reviewMinimum));
  writeFileSync(root + "predictions.json.gz", gzipSync(JSON.stringify(archive)));
}

// Enumerate the complete paired block bootstrap distribution (five blocks).
function metrics(arm: string, draw: number[]) {
  const counts = blocks.get(arm)!;
  const [h, n, g] = [0, 1, 2].map((j) => draw.reduce((s, k) => s + counts[k][j], 0));
  return [(100 * h) / n, (100 * h) / g, (200 * h) / (n + g)];
}
for (const target of recovery ? ["F", "G", "H"] : ["E"]) {
  for (const baseline of recovery ? ["A", "B", "E"] : ["A", "B"]) {
    const deltas = [[], [], []] as number[][];
    for (let i = 0; i < 5 ** 5; i++) {
      const draw = Array.from({ length: 5 }, (_, j) => Math.floor(i / 5 ** j) % 5);
      const ref = metrics(baseline, draw);
      metrics(target, draw).forEach((value, k) => deltas[k].push(value - ref[k]));
    }
    console.log(
      (recovery ? "Non-geographic " : "") + target + " minus " + baseline + " paired 95% ranges for precision, recall and F1",
      deltas.map((row) => {
        row.sort((a, b) => a - b);
        return [0.025, 0.975].map((p) => +row[Math.floor(p * row.length)].toFixed(2));
      }),
    );
  }
}
