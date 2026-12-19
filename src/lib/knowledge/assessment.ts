import { introducedConflict } from "./preflight";
import type { ABoxIndividual, ABoxObjectProp, ABoxResult } from "../../../shared/contracts/abox";
import type { TBoxModel } from "../../../shared/contracts/tbox";
import { typeClosure } from "../../../shared/ontology/hierarchy";
import { localName } from "../../../shared/ontology/iri";
import { displayName } from "../../../shared/ontology/resolution";

export interface SharedTarget {
  property: string;
  target: ABoxIndividual;
  owners: ABoxIndividual[];
}
const active = (fact: { review?: { status: string } }) => fact.review?.status !== "rejected";

// Index the proposed graph, including pending assertions. Final reasoning still
// runs on the publishable graph. Never infer that equal labels imply identity.
export function assessChanges(abox: ABoxResult, tbox: TBoxModel) {
  const byId = new Map(abox.individuals.map((i) => [i.id, i]));
  const inverse = new Set(tbox.objectProps.filter((p) => p.characteristics?.includes("inverseFunctional")).map((p) => p.uri));
  const functional = new Set(tbox.objectProps.filter((p) => p.functional).map((p) => p.uri));
  const incoming = new Map<string, Map<string, Set<string>>>();
  const outgoing = new Map<string, Map<string, Set<string>>>();
  const functionalData = new Set(tbox.dataProps.filter((p) => p.functional).map((p) => p.uri));
  const disjoint = new Map(tbox.classes.map((c) => [c.uri, c.disjointWith ?? []]));
  const add = (index: typeof incoming, id: string, property: string, value: string) => {
    let fields = index.get(id);
    if (!fields) index.set(id, (fields = new Map()));
    let ids = fields.get(property);
    if (!ids) fields.set(property, (ids = new Set()));
    ids.add(value);
  };
  const references = new Map<string, number>();
  for (const i of abox.individuals) {
    for (const link of i.objectProperties ?? []) {
      const { propUri: p, targetId: t } = link;
      references.set(t, (references.get(t) ?? 0) + 1);
      if (!active(i) || !active(link) || byId.get(t)?.review?.status === "rejected") continue;
      if (inverse.has(p)) add(incoming, t, p, i.id);
      if (functional.has(p)) add(outgoing, i.id, p, t);
    }
  }
  const shared: SharedTarget[] = [];
  const affected = new Set<string>();
  const conflicts = (index: typeof incoming) => {
    for (const [id, fields] of index)
      for (const [property, ids] of fields) {
        if (ids.size < 2) continue;
        affected.add(id);
        for (const owner of ids) affected.add(owner);
        const target = byId.get(id);
        if (index === incoming && target) shared.push({ property, target, owners: [...ids].map((x) => byId.get(x)!) });
      }
  };
  conflicts(incoming);
  conflicts(outgoing);
  function mergeConflict(ids: string[]): string | undefined {
    const members = new Set(ids);
    const types = new Set<string>();
    const data = new Map<string, string>();
    const seen = new Map<string, string>();
    for (const id of members) {
      const i = byId.get(id);
      if (!i) return "These records have changed. Refresh the draft.";
      if ([...(i.differentFrom ?? []), ...(i.keepSeparate ?? [])].some((x) => members.has(x)))
        return "An identity decision keeps these records separate.";
      for (const t of [i.classUri, ...(i.additionalTypes ?? [])]) types.add(t);
      for (const d of i.dataProperties ?? []) {
        if (!functionalData.has(d.propUri) || !active(d)) continue;
        const literal = JSON.stringify([d.value, d.datatype, d.lang]);
        if (data.has(d.propUri) && data.get(d.propUri) !== literal) return "Check conflicting values for " + localName(d.propUri) + ".";
        data.set(d.propUri, literal);
      }
      for (const index of [incoming, outgoing]) {
        for (const [p, values] of index.get(id) ?? []) {
          const key = (index === incoming ? "in" : "out") + p;
          for (const v of values) {
            const canonical = members.has(v) ? ids[0] : v;
            if (seen.has(key) && seen.get(key) !== canonical)
              return index === incoming
                ? "Separate subjects would share the same " + localName(p) + " value."
                : "The merged record would have multiple values for " + localName(p) + ".";
            seen.set(key, canonical);
          }
        }
      }
    }
    const closure = typeClosure(tbox, [...types]);
    for (const t of closure) if (disjoint.get(t)?.some((x) => closure.has(x))) return "The proposed types are disjoint.";
  }
  return { tbox, shared, affected, mergeConflict, byId, references };
}

export function keepSeparate(abox: ABoxResult, ids: string[]): ABoxResult {
  const group = new Set(ids);
  return {
    ...abox,
    individuals: abox.individuals.map((i) =>
      group.has(i.id) ? { ...i, keepSeparate: [...new Set([...(i.keepSeparate ?? []), ...ids.filter((x) => x !== i.id)])] } : i,
    ),
  };
}

// Require a unique owner for every source and every attached fact.
// Never duplicate an external identity, unrelated facts or ambiguous evidence.
export function previewSplit(abox: ABoxResult, index: ReturnType<typeof assessChanges>, issue: SharedTarget): ABoxResult | undefined {
  const { target, owners, property } = issue;
  if (
    target.iri ||
    target.sameAs?.length ||
    target.mergedFrom?.length ||
    target.differentFrom?.length ||
    target.keepSeparate?.length ||
    target.additionalTypes?.length ||
    target.splitFrom ||
    index.references.get(target.id) !== owners.length
  )
    return;
  if (abox.unresolved?.some((r) => r.subjectId === target.id || r.targetId === target.id)) return;
  const edges = owners.map((owner) => owner.objectProperties?.find((o) => o.propUri === property && o.targetId === target.id));
  if (
    owners.includes(target) ||
    edges.some((edge) => !edge?.evidence?.length || edge.evidence.some((e) => !e.documentId || e.status !== "verified"))
  )
    return;
  type Source = { documentId?: string; chunkId?: string };
  function ownerOf(ref: Source) {
    const matches = edges.flatMap((edge, n) =>
      edge!.evidence!.some((e) => e.documentId === ref.documentId && (!ref.chunkId || !e.chunkId || ref.chunkId === e.chunkId)) ? [n] : [],
    );
    return matches.length === 1 ? matches[0] : -1;
  }
  if (target.evidence?.some((e) => ownerOf(e) < 0) || target.origins?.some((o) => o.kind !== "document" || ownerOf(o) < 0)) return;
  const facts = [...(target.dataProperties ?? []), ...(target.objectProperties ?? [])];
  for (const fact of facts) {
    const refs = fact.evidence;
    if (!refs?.length || refs.some((e) => e.status !== "verified") || fact.origins?.some((o) => o.kind !== "document")) return;
    const assignments = new Set([...refs, ...(fact.origins ?? [])].map(ownerOf));
    if (assignments.size !== 1 || assignments.has(-1)) return;
  }
  const replacements = new Map<string, ABoxIndividual>();
  const parts: ABoxIndividual[] = [];
  for (const [n, owner] of owners.entries()) {
    const edge = edges[n]!;
    const belongs = (ref: Source) => ownerOf(ref) === n;
    const evidence = target.evidence?.filter(belongs);
    const origins = target.origins?.filter(belongs);
    if (!evidence?.some((e) => e.status === "verified") || !origins?.length) return;
    const id = parts.length ? target.id + "-for-" + owner.id : target.id;
    if (parts.length && index.byId.has(id)) return;
    const splitFrom = { id: target.id, owner: owner.id, property };
    parts.push({
      ...target,
      dataProperties: target.dataProperties?.filter((f) => belongs(f.evidence![0])),
      objectProperties: target.objectProperties?.filter((f) => belongs(f.evidence![0])),
      id,
      label: displayName(target) + " (" + displayName(owner) + ")",
      evidence,
      origins,
      sourceEvidence: evidence[0].quote,
      splitFrom,
    });
    const redirect = (o: ABoxObjectProp) => (o === edge ? { ...o, targetId: id } : o);
    replacements.set(owner.id, { ...owner, objectProperties: owner.objectProperties?.map(redirect) });
  }
  const next = { ...abox, individuals: abox.individuals.flatMap((i) => (i === target ? parts : [replacements.get(i.id) ?? i])) };
  if (!introducedConflict(abox, next, index.tbox)) return next;
}

// For bulk review, a high context score alone cannot substitute for an
// explicit type in the selected quote. Other classifications stay reviewable.
export function explicitTypeSupport(f: { classUri?: string; evidence: { quote: string; status: string }[] }) {
  const words = (s: string) =>
    s
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const terms = words(localName(f.classUri ?? ""));
  return (
    terms.length > 0 &&
    f.evidence.some((e) => {
      const tokens = new Set(words(e.quote));
      return e.status === "verified" && terms.every((t) => tokens.has(t));
    })
  );
}

// A browser preview is untrusted. Reconstruct the partition from stored source
// membership before corpusUserEdit checks the proof for every individual/link.
export function replaySplits(stored: ABoxResult, requested: ABoxResult, schema: TBoxModel): ABoxResult {
  const proposed = new Map(requested.individuals.map((i) => [i.id, i]));
  const marked = new Set(requested.individuals.flatMap((i) => (i.splitFrom ? [i.splitFrom.id] : [])));
  if (!marked.size) return stored;
  let current = stored;
  const index = assessChanges(stored, schema);
  for (const issue of index.shared) {
    if (!marked.has(issue.target.id)) continue;
    const snapshot = current === stored ? index : assessChanges(current, schema);
    const match = snapshot.shared.find((s) => s.target.id === issue.target.id && s.property === issue.property);
    if (!match) continue;
    const next = previewSplit(current, snapshot, match);
    if (!next) continue;
    const agrees = next.individuals
      .filter((i) => i.splitFrom?.id === issue.target.id)
      .every((i) => {
        const part = proposed.get(i.id);
        const step = i.splitFrom!;
        const owner = proposed.get(step.owner);
        return (
          part?.classUri === i.classUri &&
          part.splitFrom?.id === step.id &&
          part.splitFrom.owner === step.owner &&
          part.splitFrom.property === step.property &&
          owner?.objectProperties?.some((o) => o.propUri === step.property && o.targetId === i.id)
        );
      });
    if (agrees) current = next;
  }
  return current;
}
