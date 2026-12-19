// Keep source line identities stable across field selection, repair and replay.
export function evidenceWindows(lines: string[], fields: string[], limit: number, repair = false) {
  const ids = new Set<number>();
  let used = 0;
  const add = (i: number) => {
    if (i < 0 || i >= lines.length || ids.has(i)) return;
    const cost = lines[i].length + String(i + 1).length + 2;
    if (used + cost > limit) return;
    ids.add(i);
    used += cost;
  };
  const normal = (s: string) =>
    s
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const norm = lines.map(normal);
  const rankings = fields.map((field) => {
    const phrase = normal(field);
    const words = [...new Set(phrase.split(" ").filter((w) => w.length >= 4))];
    return norm
      .map((s, i) => {
        const hits = words.filter((w) => s.includes(w)).length;
        return { i, score: (s.includes(phrase) ? 15 : 0) + hits * 2 + (hits && s.length < 150 ? 1 : 0) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i);
  });
  for (let i = 0; i < lines.length && used < limit * (repair ? 0.25 : 0.35); i++) add(i);
  for (let k = 0; k < 12; k++)
    for (const r of rankings) {
      const hit = r[k];
      if (!hit) continue;
      add(hit.i);
      add(hit.i - 1);
      add(hit.i + 1);
    }
  const indices = [...ids].sort((a, b) => a - b);
  return { indices, text: indices.map((i) => i + 1 + " " + lines[i]).join("\n") };
}

// Allocate passage slots per question so a frequent topic cannot consume the whole budget.
export function questionWindows(lines: string[], questions: string[], budget: number) {
  const words = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .match(/[\p{L}\p{N}]{3,}/gu)
        ?.filter(
          (w) =>
            ![
              "the",
              "was",
              "are",
              "which",
              "what",
              "how",
              "does",
              "they",
              "their",
              "did",
              "that",
              "for",
              "and",
              "this",
              "with",
              "from",
              "were",
            ].includes(w),
        ),
    );
  const tokens = lines.map(words);
  const rankings = questions.map((question) => {
    const terms = [...words(question)].map((w) => [w, Math.log((1 + lines.length) / (1 + tokens.filter((t) => t.has(w)).length))] as const);
    return tokens
      .map((t, i) => ({ i, score: terms.reduce((s, [w, v]) => s + (t.has(w) ? v : 0), 0) / Math.pow(10 + t.size, 0.2) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
  });
  const selected = new Set<number>();
  function add(i: number) {
    if (i < 0 || i >= lines.length || selected.has(i)) return;
    const size = lines[i].length + 8;
    if (size <= budget) {
      selected.add(i);
      budget -= size;
    }
  }
  add(0);
  add(1);
  for (let k = 0; k < 8; k++)
    for (const r of rankings) {
      if (!r[k]) continue;
      const i = r[k].i;
      add(i);
      if (k === 0) {
        add(i - 1);
        add(i + 1);
      }
    }
  return [...selected].sort((a, b) => a - b);
}
