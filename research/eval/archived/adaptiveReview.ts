import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import type { ABoxResult } from "../../../shared/contracts/abox.ts";
import { localName } from "../../../shared/ontology/iri.ts";
import { locateQuoteDetailed } from "../../../shared/domain/sourceQuote.ts";

export function boundedSchema(t: TBoxModel) {
  return (
    !!t.classes.length &&
    !!t.objectProps.length &&
    !t.restrictions?.length &&
    t.classes.length + t.objectProps.length + t.dataProps.length <= 96
  );
}
export const coverageGuide = [
  "Include all supported literal dataProperties with exact values, units, datatype and verbatim quote. Resolve dates and identifiers to the right subjects.",
  "Use existing properties, including compatible broader properties, before inventing terms. A capability of a device differs from the property measured during an event. Match predicates to subject types, not just verbs.",
  "Resolve table codes using their headers and referenced rows. Preserve table spacing. Apply signed corrections over superseded entries, ignore withdrawn proposals. Keep distinct entities sharing initials separate. Use the full name without parenthetical abbreviations as label.",
  "Check coverage of every table row, number and named participant. Give each individual its own explicit type evidence, even when it also occurs in a relation.",
].join(" ");

export function relationRisks(text: string, nodes: Record<string, unknown>[], dropped: number) {
  const reasons: string[] = [];
  if (dropped) reasons.push("Unresolved relation endpoints");
  const links = nodes.flatMap((n) => (Array.isArray(n.objectProperties) ? n.objectProperties : []));
  if (!links.length && nodes.length > 1) reasons.push("Disconnected entities");
  const mentions = nodes.map((n) => String(n.label ?? "").toLowerCase()).filter(Boolean);
  const lines = text.split("\n").filter((l) => /\S\s{2,}\S/.test(l));
  if (lines.some((l, i) => i && /\d/.test(l) && !mentions.some((m) => l.toLowerCase().includes(m)))) reasons.push("Unmapped table rows");
  if (
    links.some((l) => /\b(?:rejected|withdrawn|voided|superseded|erroneous|not included)\b/i.test(l.quote ?? l.evidence?.[0]?.quote ?? ""))
  )
    reasons.push("Disputed relation evidence");
  return reasons;
}
export function literalRisk(text: string, graph: ABoxResult) {
  const values = graph.individuals.flatMap((n) => n.dataProperties ?? []);
  if (!values.length) return true;
  if (values.some((v) => !v.evidence?.some((e) => e.quote && locateQuoteDetailed(e.quote, text) && e.quote.includes(String(v.value)))))
    return true;
  const numbers = text
    .split(/(?<=[.!?])\s+|\n/)
    .filter((s) => !/(rejected|erroneous|withdrawn|voided|superseded)/i.test(s))
    .flatMap((s) => s.match(/\b\d+(?:\.\d+)?\b/g) ?? []);
  const represented = [...values.map((v) => String(v.value)), ...graph.individuals.map((n) => n.label ?? "")].join(" ");
  return numbers.some((n) => !represented.includes(n)) || /\b(recommend(?:ed|ation)?|should|must|limitation|formula)\b/i.test(text);
}

export function ambiguityHints(t: TBoxModel) {
  const properties = t.objectProps;
  const stem = (uri: string) =>
    localName(uri)
      .split(/(?=[A-Z])/)[0]
      .toLowerCase()
      .replace(/(ed|es|s)$/, "");
  return properties
    .filter((p) => stem(p.uri).length >= 4 && properties.some((q) => q !== p && stem(p.uri) === stem(q.uri)))
    .map((p) => localName(p.uri) + ": " + (p.comment ?? p.label ?? localName(p.uri)))
    .join("\n");
}

// Keep original line numbers for validation. Cover surrounding lines so that
// headings, antecedents and correction notices travel with ambiguous values.
export function literalWindow(text: string, graph: ABoxResult) {
  const values = graph.individuals.flatMap((n) => n.dataProperties ?? []);
  if (
    !values.length ||
    values.some((v) => !v.evidence?.some((e) => e.quote.includes(String(v.value)) && locateQuoteDetailed(e.quote, text))) ||
    /\b(recommend\w*|should|must|limitation|formula)\b/i.test(text)
  )
    return;
  const lines = text.split("\n");
  const keep = new Set<number>();
  lines.forEach((s, i) => {
    if (!/\d|correct\w*|supersed\w*|withdrawn|erratum/i.test(s)) return;
    for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) keep.add(j);
  });
  return keep.size && keep.size < lines.length ? keep : undefined;
}

// Reconcile only contradictory directions for the same table row. Require
// the longer citation to include both the original row and column headings.
export function reconcileCandidates(graph: ABoxResult, schema: TBoxModel) {
  const notes: string[] = [];
  const byId = new Map(graph.individuals.map((n) => [n.id, n]));
  const props = new Map(schema.objectProps.map((p) => [p.uri, p]));
  const redundant = new Set<string>();
  const normalize = (s: string) => s.trim().replace(/\s+/g, " ");
  for (const n of graph.individuals) {
    if (!n.objectProperties) continue;
    n.objectProperties = n.objectProperties.filter((link) => {
      const target = byId.get(link.targetId);
      if (!target || target === n || link.review) return true;
      const quotes = link.evidence?.map((e) => e.quote) ?? [];
      if (!quotes.length) return true;
      const timestamp = target.label;
      if (
        timestamp &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp) &&
        !target.dataProperties?.length &&
        !target.objectProperties?.length &&
        !target.review &&
        n.dataProperties?.some(
          (p) => p.value === timestamp && p.evidence?.some((e) => quotes.every((q) => normalize(q) === normalize(e.quote))),
        )
      ) {
        redundant.add(target.id);
        notes.push("Kept the timestamp as a literal and omitted a duplicate event identified only by " + timestamp);
        return false;
      }
      const prop = props.get(link.propUri);
      if (!prop || prop.characteristics?.includes("symmetric") || prop.inverseOf === prop.uri) return true;
      const opposite = target.objectProperties?.find((p) => p.targetId === n.id && p.propUri === link.propUri);
      if (
        opposite &&
        quotes.every(
          (q) =>
            !q.includes("\n") &&
            /\S\s{2,}\S/.test(q) &&
            opposite.evidence?.some((e) => {
              const rows = e.quote.split("\n");
              return rows.length > 1 && /\S\s{2,}\S/.test(rows[0]) && rows.slice(1).some((r) => normalize(r) === normalize(q));
            }),
        )
      ) {
        notes.push(
          "Conflicting table directions for " +
            localName(link.propUri) +
            " between " +
            n.id +
            " and " +
            target.id +
            ". Retained the header-backed candidate for human review.",
        );
        for (const e of opposite.evidence ?? []) e.review = true;
        return false;
      }
      return true;
    });
  }
  for (const n of graph.individuals) for (const link of n.objectProperties ?? []) redundant.delete(link.targetId);
  graph.individuals = graph.individuals.filter((n) => !redundant.has(n.id));
  return notes;
}
