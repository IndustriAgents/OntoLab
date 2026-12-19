import { createHash } from "node:crypto";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { direct, model } from "./luna-trial-cli.ts";
import { gunzipSync } from "node:zlib";
export const recovery = process.argv.includes("--recovery");
export const holdout = recovery || process.argv.includes("--holdout");
export const root = recovery ? "output/relations-recovery/" : holdout ? "output/relations-holdout/" : "output/relations/";
const track = "research/benchmarks/tracks/knowledge-graph-extraction/re-docred/candidate-review/";
export const schema: Record<string, string> = JSON.parse(readFileSync(track + "schema.json", "utf8"));
const filename = recovery ? "recovery" : holdout ? "holdout" : "predictions";
export const frozen = process.argv.includes("--replay")
  ? JSON.parse(gunzipSync(readFileSync(track + filename + ".json.gz")).toString("utf8"))
  : undefined;
export const geographic = new Set(["P17", "P131", "P150"]);
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const read = (name: string) => JSON.parse(readFileSync(root + name + ".json", "utf8"));
type Mention = { name: string; type: string; sent_id: number };
export const docs: {
  title: string;
  domain: string;
  sents: string[][];
  vertexSet: Mention[][];
  labels: { h: number; r: string; t: number }[];
}[] = read("sample");

// A replay never falls back to a billable request.
export async function runPrompt(id: string, prompt: string, effort?: "low", retry = false) {
  const path = root + id + ".json";
  const digest = hash(prompt);
  if (!retry && existsSync(path)) {
    const saved = read(id);
    if (saved.hash !== digest || saved.model !== model) throw Error("Stale response " + id);
    return saved;
  }
  if (frozen) throw Error("Cannot call Luna in replay mode");
  const row = { model, hash: digest, ...(await direct(prompt, { effort })) };
  writeFileSync(path, JSON.stringify(row));
  return row;
}
