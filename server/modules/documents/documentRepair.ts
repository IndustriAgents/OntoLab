import { factKey } from "../../../shared/ontology/factReview.ts";
import type { ABoxResult, ABoxIndividual, EvidenceRef } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { mergeEvidence, mergeOrigins } from "../../../shared/ontology/aboxMerge.ts";

// Reconcile after all windows are present. Only repair references, never
// identify two people from their names or rewrite an accepted assertion.
export function repairDocumentLinks(graph: ABoxResult, schema: TBoxModel, runId: string, documents: Set<string>) {
  const held = new Set<string>();
  if (!graph.unresolved?.length) return { abox: graph, notes: [] as string[], held };
  const abox = structuredClone(graph);
  const nodes = new Map(abox.individuals.map((n) => [n.id, n]));
  const properties = new Map(schema.objectProps.map((p) => [p.uri, p]));
  const index = new Map<string, Set<ABoxIndividual>>();
  const key = (doc: string, name: string) => JSON.stringify([doc, name]);
  function scoped(e: EvidenceRef) {
    return e.status === "verified" && e.documentId && documents.has(e.documentId) && e.chunkId;
  }
  for (const n of nodes.values()) {
    if (!n.label?.trim()) continue;
    for (const e of n.evidence ?? []) {
      if (!scoped(e) || !e.quote.includes(n.label)) continue;
      const k = key(e.documentId!, n.label);
      if (!index.has(k)) index.set(k, new Set());
      index.get(k)!.add(n);
    }
  }
  const notes: string[] = [];
  const attempted = new Set<string>();
  const dismissed = new Set(
    abox.unresolved!.filter((l) => l.status === "dismissed").map((l) => JSON.stringify([l.subjectId, l.propUri, l.targetId])),
  );
  abox.unresolved = abox.unresolved!.filter((link) => {
    const subject = nodes.get(link.subjectId);
    const property = properties.get(link.propUri);
    if (
      link.status !== "open" ||
      nodes.has(link.targetId) ||
      !subject ||
      !property ||
      subject.review?.status === "rejected" ||
      link.review?.by === "user" ||
      (link.review && link.review.status !== "candidate")
    )
      return true;
    const refs = (link.evidence ?? []).filter(
      (e) =>
        scoped(e) &&
        e.runId === runId &&
        e.mentions &&
        e.mentions.subject === subject.label &&
        e.mentions.object.trim() &&
        e.quote.includes(e.mentions.object) &&
        e.quote.includes(e.mentions.subject),
    );
    if (!refs.length || refs.length !== link.evidence?.length) return true;
    const cluster = JSON.stringify([subject.id, link.propUri, link.targetId]);
    if (attempted.has(cluster) || dismissed.has(cluster)) return true;
    attempted.add(cluster);
    const targets = refs.map((e) => {
      const matches = index.get(key(e.documentId!, e.mentions!.object));
      return matches?.size === 1 ? [...matches][0] : undefined;
    });
    const target = targets[0];
    if (
      !target ||
      target === subject ||
      refs.some(
        (ref) =>
          !target.evidence?.some(
            (e) => scoped(e) && e.documentId === ref.documentId && e.runId === runId && e.quote.includes(ref.mentions!.object),
          ),
      ) ||
      targets.some((t) => t !== target) ||
      target.splitFrom ||
      target.review?.status === "rejected" ||
      target.keepSeparate?.includes(link.targetId) ||
      target.differentFrom?.includes(link.targetId)
    )
      return true;
    if (
      (property.domain.length && !property.domain.includes(subject.classUri)) ||
      (property.range.length && !property.range.includes(target.classUri))
    )
      return true;
    if (dismissed.has(JSON.stringify([subject.id, link.propUri, target.id]))) return true;
    const origins = mergeOrigins(
      link.origins,
      refs.map((e) => ({ kind: "document", documentId: e.documentId, chunkId: e.chunkId })),
    );
    const existing = subject.objectProperties?.find((p) => p.propUri === link.propUri && p.targetId === target.id);
    if (existing) {
      if (existing.review?.status !== "candidate" || existing.review.by === "user") return true;
      existing.evidence = mergeEvidence(existing.evidence, refs);
      existing.origins = mergeOrigins(existing.origins, origins);
    } else {
      if (property.functional && subject.objectProperties?.some((p) => p.propUri === link.propUri)) return true;
      (subject.objectProperties ??= []).push({
        propUri: link.propUri,
        targetId: target.id,
        evidence: refs,
        origins,
        review: { by: "auto", status: "candidate", reason: "Cross-window endpoint requires verification", runId },
      });
    }
    held.add(factKey(subject.id, "link", { propUri: link.propUri, targetId: target.id }));
    notes.push("Review cross-window link " + subject.id + " → " + link.propUri + " → " + target.id);
    return false;
  });
  if (!abox.unresolved.length) delete abox.unresolved;
  if (attempted.size > notes.length) notes.push(attempted.size - notes.length + " unresolved link groups retained for manual review.");
  return { abox, notes, held };
}
