import type { ABoxIndividual, ABoxResult } from "../../../../shared/contracts/abox.ts";
import type { DecisionRunConfig } from "../../../../shared/contracts/decision.ts";
import type { DocumentChunk } from "../../../../shared/contracts/project.ts";
import type { TBoxModel, TBoxProperty } from "../../../../shared/contracts/tbox.ts";
import { satisfies } from "../../../../shared/ontology/hierarchy.ts";
import { localName, XSD } from "../../../../shared/ontology/iri.ts";
import { effectiveDomain, effectiveRange } from "../../../../shared/ontology/schemaGuide.ts";
import { executionSettings } from "../../../../server/executionSettings.ts";
import { decideInBatches, type Question } from "../../../../server/decisions/client.ts";
import type { DecisionFallbackScope } from "./fallback.ts";
import type { DecisionGap } from "./extraction.ts";

type Slot = Extract<DecisionGap, { kind: "attribute" | "relationship" }>;
interface Candidate {
  chunk: DocumentChunk;
  start: number;
  end: number;
  subject: ABoxIndividual;
  object?: ABoxIndividual;
  property: TBoxProperty;
  score: number;
  gap: Slot;
}

const MAX_SLOTS = 16;
const MAX_REQUESTED_SLOTS = 10;
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const stopWords = new Set(
  "a an and are as at be by can for from has in into is it its may of on or that the their them this to was were which will with".split(
    " ",
  ),
);
const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const name = (value: string) => words(value).join(" ");
const terms = (value: string) =>
  new Set(
    words(value.replace(/\bno\.(?=\s)/gi, "number"))
      .filter((word) => word.length > 2 && !stopWords.has(word) && !/^\d/.test(word))
      .map((word) => word.replace(/(?:sses|ies|s)$/, (ending) => (ending === "sses" ? "ss" : ending === "ies" ? "y" : ""))),
  );
const propertyLabel = (prop: TBoxProperty) =>
  prop.label ??
  localName(prop.uri)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ");
const typeSet = (individual: ABoxIndividual) => [individual.classUri, ...(individual.additionalTypes ?? [])];
const contains = (text: string, match: string) => !!match && ` ${text} `.includes(` ${match} `);

/** Match potential missing slots to a specific source sentence, keeping the title and section subject as context. */
export function coverageCandidates(tbox: TBoxModel, chunks: DocumentChunk[], prior: ABoxResult): Candidate[] {
  const entities = prior.individuals.filter((individual) => individual.label);
  const aliases = entities.map((individual) => {
    const full = name(individual.label!);
    const short = full.replace(/\s+[a-z]{1,6}\s+\d[\p{L}\p{N}]*$|\s+[a-z]{1,6}\d[\p{L}\p{N}]*$/u, "");
    return {
      individual,
      full,
      short: short !== full && !entities.some((other) => other.id !== individual.id && contains(name(other.label!), short)) ? short : "",
    };
  });
  const properties = [...tbox.dataProps, ...tbox.objectProps].map((property) => ({
    property,
    label: terms(propertyLabel(property)),
    description: terms(property.comment ?? ""),
    domain: effectiveDomain(tbox, property),
    range: effectiveRange(tbox, property),
  }));
  const matches = (text: string) => {
    const hits = aliases.flatMap(({ individual, full, short }) => {
      const alias = contains(text, full) ? full : contains(text, short) ? short : "";
      return alias ? [{ individual, alias, start: ` ${text} `.indexOf(` ${alias} `) }] : [];
    });
    return hits
      .filter((hit) => !hits.some((other) => other.start === hit.start && other.alias.length > hit.alias.length))
      .sort((a, b) => a.start - b.start)
      .map(({ individual }) => individual);
  };
  const found = new Map<string, Candidate>();
  const ordered = [...chunks].sort((a, b) => a.start - b.start);
  const title = matches(name(ordered[0]?.text.trimStart().split("\n", 1)[0] ?? ""));
  let heading: ABoxIndividual[] = [];
  let previousEnd = 0;
  for (const chunk of ordered) {
    for (const line of chunk.text.matchAll(/[^\n]+/g)) {
      if (chunk.start + line.index + line[0].length <= previousEnd) continue;
      if (/^\s*#{1,6}\s+/.test(line[0])) {
        heading = matches(name(line[0]));
        continue;
      }
      for (const sentence of segmenter.segment(line[0])) {
        const quote = sentence.segment.trim();
        if (quote.length < 12 || quote.length > 420) continue;
        const start = line.index + sentence.index + sentence.segment.indexOf(quote);
        const end = start + quote.length;
        if (chunk.start + end <= previousEnd) continue;
        // Join segments split by an abbreviation immediately preceding an identifier.
        const withPrefix = /\bno\.\s*$/i.test(line[0].slice(0, sentence.index)) ? line[0].trim() : quote;
        const evidenceStart = withPrefix === quote ? start : line.index + line[0].indexOf(withPrefix);
        const evidenceEnd = evidenceStart + withPrefix.length;
        const numeric = /(?<![\p{L}\p{N}_-])\d+(?:[.,]\d+)*(?![\p{L}\p{N}_-])/u.test(withPrefix);
        const literal = numeric || /["“][^"”]+["”]|\b[A-Z]+(?:-\w+)+\d\b/.test(withPrefix);
        const explicit = matches(name(withPrefix));
        const sentenceTerms = terms(withPrefix);
        for (const { property, label, description, domain, range } of properties) {
          const labelHits = [...label].filter((word) => sentenceTerms.has(word)).length;
          const descriptionHits = [...description].filter((word) => sentenceTerms.has(word)).length;
          if (!labelHits && descriptionHits < 2) continue;
          const domains = explicit.filter((individual) => satisfies(tbox, domain, typeSet(individual)));
          const subjects = domains.length
            ? domains
            : (heading.length ? heading : title).filter((individual) => satisfies(tbox, domain, typeSet(individual)));
          if (!subjects.length) continue;
          for (const subject of subjects) {
            const existing = property.kind === "data" ? subject.dataProperties : subject.objectProperties;
            if ((property.kind === "data" || property.functional) && existing?.some((fact) => fact.propUri === property.uri)) continue;
            const objects =
              property.kind === "data"
                ? [undefined]
                : explicit.filter(
                    (object) =>
                      object.id !== subject.id &&
                      satisfies(tbox, range, typeSet(object)) &&
                      !subject.objectProperties?.some((fact) => fact.propUri === property.uri && fact.targetId === object.id) &&
                      !object.objectProperties?.some(
                        (fact) =>
                          fact.propUri === property.uri &&
                          fact.targetId === subject.id &&
                          fact.evidence?.some(
                            (ref) =>
                              ref.documentId === chunk.documentId &&
                              ref.status === "verified" &&
                              ref.start != null &&
                              ref.end != null &&
                              ref.start < chunk.start + evidenceEnd &&
                              ref.end > chunk.start + evidenceStart,
                          ),
                      ),
                  );
            const needsValue = range.some((datatype) => datatype.startsWith(XSD) && !/(?:string|boolean|langString)$/.test(datatype));
            if (
              property.kind === "data" &&
              ((needsValue && !numeric) || (!literal && (!domains.length || !labelHits || labelHits < label.size)))
            )
              continue;
            for (const object of objects) {
              const reason = "source cue for a missing fact";
              const gap: Slot = object
                ? { kind: "relationship", reason, subject: subject.id, property: property.uri, object: object.id }
                : { kind: "attribute", reason, subject: subject.id, property: property.uri };
              const candidate = {
                chunk,
                start: evidenceStart,
                end: evidenceEnd,
                subject,
                object,
                property,
                gap,
                score:
                  labelHits * 3 +
                  Math.min(descriptionHits, 4) +
                  (object && explicit.indexOf(subject) < explicit.indexOf(object) ? 2 : 0) +
                  (domains.length ? 1 : 0) +
                  (literal && !object ? 2 : 0),
              };
              const key = JSON.stringify([subject.id, property.uri, object?.id]);
              if (candidate.score > (found.get(key)?.score ?? 0)) found.set(key, candidate);
            }
          }
        }
      }
    }
    previousEnd = Math.max(previousEnd, chunk.start + chunk.text.length);
  }
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, MAX_SLOTS);
}

export async function reviewDecisionCoverage(config: DecisionRunConfig, tbox: TBoxModel, chunks: DocumentChunk[], prior: ABoxResult) {
  const candidates = coverageCandidates(tbox, chunks, prior);
  const sections = new Map<string, { id: string; text: string }>();
  const questions: Record<string, Question> = {};
  for (const [index, candidate] of candidates.entries()) {
    const { chunk, start, end, subject, object, property } = candidate;
    const key = `${chunk.id}:${start}:${end}`;
    const section = sections.get(key) ?? { id: String(sections.size + 1), text: chunk.text.slice(start, end) };
    sections.set(key, section);
    questions[`gap_${index}`] = {
      type: "noul",
      instructions: `Does excerpt ${section.id} explicitly state the ${propertyLabel(property)} of "${subject.label}"${object ? ` as "${object.label}"` : ""}? ${property.comment ?? ""}`,
      criteria: {
        false: "The excerpt has no such value or relationship for this subject, or mentions it only as a possibility.",
        true: "The excerpt states the actual value or relationship for this subject, directly or through an unambiguous reference.",
      },
    };
  }
  if (!candidates.length) return { scopes: [], trace: [], candidates: [] };
  const state = [...sections.values()].map(({ id, text }) => `Excerpt ${id}: ${text}`).join("\n");
  const { answers, trace } = await decideInBatches(config, state, questions, AbortSignal.timeout(executionSettings().timeoutMs));
  const scopes = new Map<string, DecisionFallbackScope>();
  const assessed = candidates.map(({ chunk, start, end, gap, score }, index) => {
    const answer = answers[`gap_${index}`];
    const confidence = answer?.type === "noul" ? answer.noul : null;
    return { chunk, start, end, gap, score, confidence };
  });
  const routed = assessed
    .filter(({ confidence, score }) => confidence != null && (confidence >= 0.5 || (confidence > 0.2 && score >= 7)))
    .sort((a, b) => Number(b.confidence! >= 0.8) - Number(a.confidence! >= 0.8) || b.score - a.score)
    .slice(0, MAX_REQUESTED_SLOTS);
  for (const { chunk, start, end, gap } of routed) {
    const id = `coverage:${chunk.id}:${start}:${end}`;
    const scope = scopes.get(id) ?? { id, chunk, bounds: { start, end }, gaps: [] };
    scope.gaps.push(gap);
    scopes.set(id, scope);
  }
  return {
    scopes: [...scopes.values()],
    trace,
    candidates: assessed.map(({ chunk, start, end, gap, score, confidence }) => ({
      chunkId: chunk.id,
      start: chunk.start + start,
      end: chunk.start + end,
      gap,
      score,
      confidence,
    })),
  };
}
