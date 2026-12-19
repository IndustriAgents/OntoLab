import type { ABoxResult, EvidenceRef } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { satisfies } from "../../../shared/ontology/hierarchy.ts";
import { mergeEvidence } from "../../../shared/ontology/aboxMerge.ts";

const wdt = "http://www.wikidata.org/prop/direct/";
const roles = new Map([
  [wdt + "P175", "performer"],
  [wdt + "P112", "founder"],
  ["https://schema.org/founder", "founder"],
  ["http://schema.org/founder", "founder"],
  ["https://schema.org/byArtist", "performer"],
  ["http://schema.org/byArtist", "performer"],
]);
const clean = (s: string) => s.replace(/\s+/gu, " ").trim();
const escaped = (s: string) => clean(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Resolve a sentence-initial “They” only for a lead explicitly naming a band.
// Require an uninterrupted chain of subject-led clauses back to a named band.
function bandContext(text: string, offset: number, artist: string): string | undefined {
  const name = escaped(artist);
  if (!new RegExp(`^${name} (?:are|is|was|were) (?:a|an|the) [^.!?]{0,80}\\b(?:band|group|duo|trio)\\b`, "iu").test(clean(text))) return;
  const before = text.slice(0, offset);
  const sentences = [...before.matchAll(/[^.!?\n]+[.!?]/gu)];
  for (const sentence of sentences.slice(-4).reverse()) {
    const start = sentence.index! + sentence[0].length - sentence[0].trimStart().length;
    if (offset - start > 900) return;
    if (new RegExp(`^${name} (?:have|had|has|are|were|is|was|released|played|recorded)\\b`, "iu").test(clean(sentence[0]))) {
      // Text omitted by the sentence splitter (e.g. an intervening heading) makes the antecedent uncertain.
      const intervening = clean(before.slice(start + sentence[0].trimStart().length));
      if (intervening && !/^(?:They\s+[^.!?]+[.!?]\s*)+$/iu.test(intervening)) return;
      return text.slice(start, offset);
    }
    if (!/^They\s/iu.test(clean(sentence[0]))) return;
  }
}

function reverseSupport(role: string, source: string, ref: EvidenceRef): EvidenceRef | undefined {
  if (ref.documentId || ref.runId || ref.chunkId || ref.status === "legacy" || ref.status === "vision") return;
  const mentions = ref.mentions;
  if (!mentions || !ref.quote.trim() || !mentions.subject.trim() || !mentions.object.trim()) return;
  const at = source.indexOf(ref.quote);
  if (at < 0 || source.indexOf(ref.quote, at + 1) !== -1) return;
  // A quoted fragment can omit negation or attribution that governs the clause.
  if (at > 0 && !/(?:[.!?]\s*|\n\s*)$/u.test(source.slice(0, at))) return;
  const quote = clean(ref.quote);
  if (/\b(?:not|never|allegedly|alleged|reportedly|purported|rumou?red|would|might|could|planned|denied)\b/iu.test(quote)) return;
  const agent = escaped(mentions.subject),
    work = escaped(mentions.object);
  const tail = "(?=$|\\s*[.,;:!?]|\\s+(?:in|on|at|during)\\b)";
  const article = "(?:the |a |an )?";
  let citation = ref.quote;
  let supported = false;
  if (role === "founder") {
    const clause = clean(quote.replace(/\([^()]*\)/gu, " "));
    supported = new RegExp(
      `^(?:${agent} (?:founded|co-founded|(?:is|was) (?:the|a) (?:co-)?founder of) ${article}${work}|${work} (?:was|is) (?:co-)?founded by ${article}${agent})${tail}`,
      "iu",
    ).test(clause);
  } else {
    supported = new RegExp(
      `^(?:${agent} (?:performed|sang|recorded) ["“]?${work}["”]?|${work} (?:was|is) (?:performed|sung|recorded) by ${agent})${tail}`,
      "iu",
    ).test(quote);
    if (!supported && /^They (?:have |had )?released /iu.test(quote)) {
      const prefix = bandContext(source, at, mentions.subject);
      if (!prefix) return;
      const single =
        /^They (?:have |had )?released (?:their|a|an) (?:debut |first )?(?:album|single|song)\s*,?\s+(.+?)(?:\s*,\s*(?:on|in)\b|[.!?]$|$)/iu.exec(
          quote,
        );
      const list = /^They (?:have |had )?released (?:\w+ )?(?:singles|songs|albums)(?: in [^:.;!?]+)?\s*:\s*(.+?)[.!?]?$/iu.exec(quote);
      const titles = single ? [single[1]] : (list?.[1] ?? "").split(/\s*,\s*(?:and\s+)?|\s+and\s+/iu);
      supported = titles.some((title) => clean(title).toLowerCase() === clean(mentions.object).toLowerCase());
      citation = prefix + ref.quote;
    }
  }
  if (supported) return { quote: citation, status: "unverified", mentions: { subject: mentions.object, object: mentions.subject } };
}

/** Move a newly extracted edge only when every located citation establishes the opposite roles. */
export function correctRelationDirection(abox: ABoxResult, schema: TBoxModel, source: string) {
  const props = new Map(schema.objectProps.filter((p) => roles.has(p.uri)).map((p) => [p.uri, p]));
  if (!props.size) return;
  const nodes = new Map(abox.individuals.map((n) => [n.id, n]));
  const original = abox.individuals.flatMap((head) => (head.objectProperties ?? []).map((edge) => ({ head, edge })));
  for (const { head, edge } of original) {
    const prop = props.get(edge.propUri),
      target = nodes.get(edge.targetId);
    if (!prop || !target || target === head || edge.review || edge.origins?.length || !edge.evidence?.length) continue;
    if (
      !satisfies(schema, prop.domain, [target.classUri, ...(target.additionalTypes ?? [])]) ||
      !satisfies(schema, prop.range, [head.classUri, ...(head.additionalTypes ?? [])])
    )
      continue;
    const corrected = edge.evidence.map((ref) => reverseSupport(roles.get(prop.uri)!, source, ref));
    if (!corrected.every((r): r is EvidenceRef => !!r)) continue;
    const existing = target.objectProperties?.find((e) => e.propUri === prop.uri && e.targetId === head.id);
    if (existing?.review || existing?.origins?.length) continue;
    if (existing) existing.evidence = mergeEvidence(existing.evidence, corrected);
    else (target.objectProperties ??= []).push({ propUri: prop.uri, targetId: head.id, evidence: corrected });
    head.objectProperties = head.objectProperties!.filter((e) => e !== edge);
  }
}
