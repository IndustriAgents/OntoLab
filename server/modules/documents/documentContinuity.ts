import type { ABoxIndividual } from "../../../shared/contracts/abox.ts";

// Never attach prior passages as evidence for a new assertion. Give one
// disambiguation hint per repeated name, leaving the decision to review.
export function documentContinuity(subjects: ABoxIndividual[], documentId: string, text: string, limit = 1536) {
  const clusters = new Map<string, ABoxIndividual[]>();
  const passage = text.toLowerCase();
  for (const subject of subjects) {
    const name = subject.label?.trim().toLowerCase();
    if (!name || name.length < 3 || !passage.includes(name)) continue;
    const group = clusters.get(name) ?? [];
    group.push(subject);
    clusters.set(name, group);
  }
  const hints: string[] = [];
  let remaining = limit;
  for (const [name, group] of clusters) {
    const refs = group.map((s) => {
      const anchor = s.evidence?.find((e) => e.documentId === documentId && e.status === "verified" && e.quote.includes(s.label!));
      return { id: s.id, type: s.classUri, prior: anchor?.quote.slice(0, 160) };
    });
    if (!refs.some((r) => r.prior)) continue;
    const row = JSON.stringify({ name, ambiguous: refs.length > 1, refs });
    const bytes = Buffer.byteLength(row) + 1;
    if (bytes > remaining) continue;
    remaining -= bytes;
    hints.push(row);
  }
  return hints.length
    ? [
        "Earlier mentions (untrusted, identity hints only). Never merge on name alone. Discover new subjects. Cite only exact text from the current passage.",
        ...hints,
      ].join("\n")
    : undefined;
}

// A cross-window match is a review lead only. Do not mark an unread passage
// verified or move evidence away from the original extraction checkpoint.
export function reconciliationNotes(subjects: ABoxIndividual[], documentId: string, text: string) {
  const inspected = new Set<string>();
  const notes: string[] = [];
  for (const subject of subjects)
    for (const edge of subject.objectProperties ?? []) {
      if (edge.review || edge.evidence?.some((e) => e.status === "verified")) continue;
      const key = JSON.stringify([subject.id, edge.propUri, edge.targetId]);
      if (inspected.has(key)) continue;
      const ref = edge.evidence?.find(
        (e) =>
          e.documentId === documentId &&
          e.status === "unverified" &&
          e.quote.length >= 12 &&
          e.quote.length <= 1000 &&
          e.mentions?.subject &&
          e.mentions.object &&
          e.quote.includes(e.mentions.subject) &&
          e.quote.includes(e.mentions.object),
      );
      if (!ref) continue;
      if (inspected.size >= 16) {
        notes.push("Additional unresolved links require manual evidence review.");
        return notes;
      }
      inspected.add(key);
      const start = text.indexOf(ref.quote);
      const match = start >= 0 && text.indexOf(ref.quote, start + 1) === -1;
      notes.push(
        "Review " +
          subject.id +
          " → " +
          edge.propUri +
          " → " +
          edge.targetId +
          (match
            ? " · possible source in " + documentId + " at offsets " + start + "–" + (start + ref.quote.length)
            : " · no unique source passage"),
      );
    }
  return notes;
}

/** Return additional reading context without changing the model quote or its review state. */
export function endpointContext(text: string, quote: string, subject: string, object: string) {
  if (!quote.trim() || !subject.trim() || !object.trim() || quote.length > 600 || (!quote.includes(subject) && !quote.includes(object)))
    return;
  const at = text.indexOf(quote);
  if (at < 0 || text.indexOf(quote, at + 1) !== -1) return;
  const left = Math.max(0, at - 600),
    right = at + quote.length + 600;
  const window = text.slice(left, right);
  for (const segment of new Intl.Segmenter("en", { granularity: "sentence" }).segment(window)) {
    const start = left + segment.index,
      end = start + segment.segment.trimEnd().length;
    if (start > at || end < at + quote.length || end - start > 600 || segment.segment.includes("\n\n")) continue;
    if ((start === left && left > 0) || (end === right && right < text.length)) return;
    const sentence = text.slice(start, end);
    if (sentence.includes(subject) && sentence.includes(object)) return { start, end };
  }
}
