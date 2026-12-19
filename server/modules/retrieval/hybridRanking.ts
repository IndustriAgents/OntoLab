import { cosine, type Embedder } from "../../ml/embeddings.ts";
const words = (s: string) =>
  new Set(
    s
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((w) => w.length >= 3 && !stop.has(w)),
  );
const stop = new Set("the and that for from which this was has are with not description defined".split(" "));
export function fuseTerms(text: string, terms: string[], semantic: number[]) {
  if (terms.length !== semantic.length) throw Error("Inconsistent term vector count");
  const q = words(text);
  const lex = terms.map((t) => {
    const tokens = words(t);
    return [...tokens].filter((w) => q.has(w)).length / Math.sqrt(1 + tokens.size);
  });
  const rank = (scores: number[]) => {
    const positions = new Array<number>(scores.length);
    scores
      .map((_, i) => i)
      .sort((a, b) => scores[b] - scores[a])
      .forEach((i, j) => (positions[i] = j + 1));
    return positions;
  };
  const l = rank(lex),
    s = rank(semantic);
  return terms.map((_, i) => ({
    i,
    semanticRank: s[i],
    lexicalRank: lex[i] ? l[i] : null,
    score: 1 / (20 + s[i]) + (lex[i] ? 1 / (20 + l[i]) : 0),
  }));
}
export async function rankPassages(embedder: Embedder, terms: string[], texts: string[]) {
  const vectors = await embedder.embed(terms);
  const queries = await embedder.embed(texts);
  return queries.map((query, i) =>
    fuseTerms(
      texts[i],
      terms,
      vectors.map((v) => cosine(v, query)),
    ).sort((a, b) => b.score - a.score),
  );
}
