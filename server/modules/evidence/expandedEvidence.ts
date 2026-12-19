import { evidenceWindows, questionWindows } from "./evidenceWindows.ts";
import { rankPassages } from "../retrieval/hybridRanking.ts";
import type { Embedder } from "../../ml/embeddings.ts";

// Preserve every previously selected line. Spend extra context on short keys,
// distributed matches and the continuation of cut paragraphs.
export function expandRecordEvidence(lines: string[], fields: string[], repair = false) {
  const base = evidenceWindows(lines, fields, repair ? 6500 : 16000, repair);
  const included = new Set(base.indices);
  let left = (repair ? 8500 : 21500) - base.text.length;
  const add = (i: number) => {
    if (i < 0 || i >= lines.length || included.has(i)) return;
    const cost = lines[i].length + String(i + 1).length + 2;
    if (cost > left) return;
    included.add(i);
    left -= cost;
  };
  const stems = (text: string) =>
    new Set(
      (
        text
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .toLowerCase()
          .match(/[\p{L}\p{N}]{3,}/gu) ?? []
      ).map((w) => w.replace(/(ing|ed|s)$/, "")),
    );
  const words = lines.map(stems);
  const ranks = fields.map((field) => {
    const terms = [...stems(field)].filter((t) => t.length >= 3);
    const hits = words.map((ws, i) => ({ i, count: terms.filter((t) => ws.has(t)).length })).filter((h) => h.count);
    // Prefer one occurrence near the end over repeating the opening definition.
    return hits.sort((a, b) => b.count - a.count || b.i - a.i);
  });
  for (let k = 0; k < 4; k++) for (const r of ranks) if (r[k]) add(r[k].i);
  for (const i of [...included]) {
    if (!/[.!?;:]$/.test(lines[i])) add(i + 1);
    if (/^[a-z]/.test(lines[i])) add(i - 1);
  }
  const indices = [...included].sort((a, b) => a - b);
  return { indices, text: indices.map((i) => i + 1 + " " + lines[i]).join("\n") };
}

// A retrieval experiment on paragraph-numbered texts. Never truncate a paragraph.
export async function expandQuestionEvidence(lines: string[], questions: string[], embedder: Embedder) {
  const base = questionWindows(lines, questions, 17500);
  const selected = new Set(base);
  const cost = (i: number) => lines[i].length + 8;
  let remaining = Math.ceil(lines.reduce((sum, _, i) => sum + cost(i), 0) * 0.77) - base.reduce((sum, i) => sum + cost(i), 0);
  const add = (i: number) => {
    if (i < 0 || i >= lines.length || selected.has(i) || cost(i) > remaining) return;
    selected.add(i);
    remaining -= cost(i);
  };
  const ranks = await rankPassages(embedder, lines, questions);
  for (let k = 0; k < 12; k++)
    for (const rank of ranks) {
      const hit = rank[k];
      if (!hit) continue;
      add(hit.i);
      if (k === 0) {
        add(hit.i - 1);
        add(hit.i + 1);
      }
    }
  for (const i of [...selected]) {
    add(i - 1);
    add(i + 1);
  }
  return [...selected].sort((a, b) => a - b);
}
