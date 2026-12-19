import { createHash } from "node:crypto";
import type { ABoxResult } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { localName } from "../../../shared/ontology/iri.ts";
import { typeClosure } from "../../../shared/ontology/hierarchy.ts";
import { sourceMention } from "../../../server/modules/extraction/sourceRelations.ts";
import { locateQuoteDetailed } from "../../../shared/domain/sourceQuote.ts";

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim().replace(/^["“]|["”]$/g, ""))
    .filter(Boolean);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const negative =
  /\b(?:not included|not available|excluded|not supplied|not provided|optional|on request|sold separately|not part of|not offered)\b/i;
const mixed = /\b(?:and|but|however|except|although|instead|has|with|includes)\b|[;,]/i;

// Match whole, unambiguous English exclusion statements only. Leave mixed
// clauses for review. Never interpret "not only" as an exclusion.
export function excludedStatement(s: string) {
  return (
    !/\bnot only\b/i.test(s) &&
    ((!mixed.test(s) &&
      /\b(?:is|are|was|were) (?:not included|not available|excluded|not supplied|not provided|optional|available on request|sold separately|not part of|not offered)\b/i.test(
        s,
      )) ||
      /^[^,;.!?]+?\s+(?:is|are) available on request but (?:is|are) not included[.!?]?$/i.test(s))
  );
}
function typeSentence(lines: string[], label: string, cls: string) {
  const name = label.replace(/^the\s+/i, "").trim();
  if (!name || !cls) return;
  const pattern = new RegExp(
    "^(?:the\\s+)?" + escape(name) + "\\s+(?:is|are|was|were)\\s+(?:(?:a|an|the)\\s+)?" + escape(cls) + "(?=\\s|[.!?,]|$)",
    "iu",
  );
  const hits = lines.filter(
    (line) => pattern.test(line) && !negative.test(line) && !/\b(?:if|unless|hypothetical|might|would)\b/i.test(line),
  );
  if (hits.length === 1) return hits[0];
}

// Class claims and edges have different justifications. Do not copy a
// relationship quotation over a located explicit subject classification.
export function groundClaims(graph: ABoxResult, schema: TBoxModel, text: string, fixed = true) {
  const lines = sentences(text);
  // Do not suppress explicit ontology concepts such as "optionalAccessory".
  const modelsConditions = [...schema.classes, ...schema.objectProps].some((t) =>
    /exclud|optional|condition|unavailable|prohibit|without|onrequest/i.test(localName(t.uri)),
  );
  const excluded = fixed && !modelsConditions ? lines.filter(excludedStatement) : [];
  const withheld = (quote: string) =>
    !!quote && excluded.some((line) => line.includes(quote)) && !lines.some((line) => !excluded.includes(line) && line.includes(quote));
  const notes = excluded.map((line) => "Excluded or conditional mention · " + line);
  const suppressed = new Set<string>();
  const classes = new Map(schema.classes.map((c) => [c.uri, c]));
  const individualCopies = graph.individuals.map((i) => {
    const label = i.label || i.id;
    const cls = classes.get(i.classUri);
    const type = typeSentence(lines, label, (cls?.label || localName(i.classUri)).replace(/([a-z])([A-Z])/g, "$1 $2"));
    const links = i.objectProperties?.flatMap((link) => {
      const evidence = link.evidence?.filter((e) => !withheld(e.quote));
      if (link.evidence?.length && !evidence?.length) return [];
      return [{ ...link, evidence }];
    });
    const refs = i.evidence?.filter((e) => !withheld(e.quote));
    if (!type && !links?.length && !i.dataProperties?.length && excluded.length) {
      const mentions = lines.filter((line) => sourceMention(label, line));
      if (
        (mentions.length && mentions.every((line) => excluded.includes(line))) ||
        (!mentions.length && i.evidence?.length && !refs?.length)
      )
        suppressed.add(i.id);
    }
    return {
      ...i,
      objectProperties: links,
      ...(type
        ? { sourceEvidence: type, evidence: [{ quote: type, status: "unverified" as const }] }
        : { evidence: refs, sourceEvidence: i.sourceEvidence && withheld(i.sourceEvidence) ? refs?.[0]?.quote : i.sourceEvidence }),
    };
  });
  for (const i of individualCopies) for (const link of i.objectProperties ?? []) suppressed.delete(link.targetId);
  const individuals = individualCopies.filter((i) => !suppressed.has(i.id));
  const subjects = new Set(individuals.filter((i) => i.objectProperties?.length).map((i) => i.id));
  for (const i of individuals)
    if (subjects.has(i.id)) {
      const cls = (classes.get(i.classUri)?.label || localName(i.classUri)).replace(/([a-z])([A-Z])/g, "$1 $2");
      if (!i.evidence?.some((e) => sourceMention(cls, e.quote))) notes.push("Check type evidence · " + (i.label ?? i.id) + " → " + cls);
    }
  return { abox: { ...graph, individuals }, notes };
}

// A stable sample keeps repeats reproducible and never stores source text in the key.
export function auditPercent() {
  const value = Number(process.env.ONTOLAB_RELATION_AUDIT_PERCENT);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : 0;
}
export function auditSelected(text: string, percent = auditPercent()) {
  return percent > 0 && createHash("sha256").update(text).digest().readUInt32BE(0) / 2 ** 32 < percent / 100;
}

// A second pass can add missing links, but cannot veto an assertion. Skip
// it only for short explicit passages with every sentence accounted for.
export function reviewReasons(text: string, schema: TBoxModel, nodes: Record<string, unknown>[], dropped: number) {
  const reasons = new Set<string>();
  const lines = sentences(text);
  const ids = new Map(nodes.map((n) => [n.id, n]));
  const props = new Map(schema.objectProps.map((p) => [p.uri, p]));
  const quotes = new Map<string, Set<string>>();
  const seen = new Map<string, string>();
  if (dropped || !nodes.length) reasons.add("Dropped or empty extraction");
  for (const node of nodes) {
    const links = Array.isArray(node.objectProperties) ? node.objectProperties : [];
    if (links.length) {
      const cls = localName(String(node.classUri)).replace(/([a-z])([A-Z])/g, "$1 $2");
      if (!typeSentence(lines, String(node.label ?? node.id), cls) && !sourceMention(cls, String(node.sourceEvidence ?? "")))
        reasons.add("Unclear type evidence");
    }
    for (const link of links) {
      const prop = props.get(link.propUri),
        target = ids.get(link.targetId);
      if (!prop || !target) {
        reasons.add("Unknown endpoint");
        continue;
      }
      const compatible = (n: Record<string, unknown>, domains: string[]) =>
        !domains.length || domains.some((c) => typeClosure(schema, [String(n.classUri)]).has(c));
      if (!compatible(node, prop.domain) || !compatible(target, prop.range)) reasons.add("Incompatible endpoint types");
      const quote = String(link.quote ?? "");
      if (
        !locateQuoteDetailed(quote, text) ||
        !sourceMention(String(link.mentions?.subject ?? node.label ?? node.id), quote) ||
        !sourceMention(String(link.mentions?.object ?? target.label ?? target.id), quote)
      )
        reasons.add("Unclear endpoint evidence");
      const targets = quotes.get(normalize(quote)) ?? new Set<string>();
      targets.add(link.targetId);
      quotes.set(normalize(quote), targets);
      for (const [key, value] of [
        [prop.functional && "f:" + prop.uri + ":" + node.id, link.targetId],
        [prop.characteristics?.includes("inverseFunctional") && "i:" + prop.uri + ":" + link.targetId, node.id],
      ]) {
        if (!key) continue;
        if (seen.has(key) && seen.get(key) !== value) reasons.add("Conflicting identities");
        seen.set(key, value);
      }
    }
  }
  for (const line of lines) {
    if (/\bwith\b/i.test(line) && !quotes.has(normalize(line))) reasons.add("Uncovered relation clause");
    if (negative.test(line) || /\b(?:it|its|they|their|unless|without|not|may|if|except|or)\b/i.test(line)) {
      reasons.add("Conditional or indirect wording");
      continue;
    }
    const targets = quotes.get(normalize(line));
    if (targets) {
      // Do not count conjunctions inside a named ontology class as list separators.
      let list = line;
      for (const id of targets) {
        const cls = localName(String(ids.get(id)?.classUri)).replace(/([a-z])([A-Z])/g, "$1 $2");
        if (/\band\b/i.test(cls)) list = list.replace(new RegExp(escape(cls), "ig"), "item");
      }
      const count = list.split(/,\s*(?:and\s+)?|\s+and\s+/i).length;
      if (targets.size < count) reasons.add("Incomplete list");
    } else if (
      !nodes.some((n) =>
        typeSentence([line], String(n.label ?? n.id), localName(String(n.classUri)).replace(/([a-z])([A-Z])/g, "$1 $2")),
      ) &&
      !excludedStatement(line)
    )
      reasons.add("Uncovered sentence");
  }
  if (!quotes.size) reasons.add("No supported relations");
  return [...reasons];
}
