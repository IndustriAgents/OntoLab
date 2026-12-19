import { createHash } from "node:crypto";
import type { ABoxIndividual, ABoxResult, ExtractDoc } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { satisfies } from "../../../shared/ontology/hierarchy.ts";
import type { CallContext } from "./extract.ts";
import type { Embedder } from "../../../server/ml/embeddings.ts";
import { sourceMention } from "../../../server/modules/extraction/sourceRelations.ts";
import { pairPropertyRetrieval } from "../../../server/modules/extraction/pairPropertyRetrieval.ts";
import { reviewRelationCoverage } from "./relationCoverage.ts";
import { scoreTermsDetailed, subTBox } from "../../../server/modules/extraction/schemaRetrieval.ts";

/** Experimental single-document review of a completed graph. The original graph is kept for the paired comparison. */
export async function targetedRelationReview(
  base: ABoxResult,
  tbox: TBoxModel,
  doc: ExtractDoc,
  embedder: Embedder,
  ctx: CallContext,
  mode: "document" | "pair" = "document",
) {
  const abox = structuredClone(base);
  const used = new Set(base.individuals.flatMap((n) => (n.objectProperties ?? []).map((p) => p.propUri)));
  const schemaKey = createHash("sha256").update(JSON.stringify(tbox)).digest("hex");
  const properties = new Map(tbox.objectProps.map((p) => [p.uri, p]));
  const selection = mode === "pair" ? await pairPropertyRetrieval(base, tbox, doc, embedder, schemaKey) : undefined;
  let shortlist: string[];
  if (selection) {
    shortlist = [...new Set(selection.pairs.flatMap((p) => p.properties))];
  } else {
    const scores = await scoreTermsDetailed(tbox, doc.text, embedder, schemaKey);
    const ranked = scores.rows
      .filter((r) => properties.has(r.term))
      .sort((a, b) => b.score - a.score)
      .map((r) => r.term);
    shortlist = [...new Set([...ranked.filter((p) => !used.has(p)).slice(0, 8), ...ranked])].slice(0, 12);
  }
  const sub = subTBox(tbox, new Set(tbox.classes.map((c) => c.uri)), new Set(shortlist));
  const trace = { shortlist, ...selection, embedder: embedder.id, proposed: 0, located: 0, accepted: 0 };
  if (!shortlist.length || !doc.text.trim()) return { abox, trace, usage: { input_tokens: 0, output_tokens: 0 } };

  const review = await reviewRelationCoverage(
    base.individuals.map((n) => ({ ...n })),
    sub,
    [doc],
    ctx,
    selection
      ? "Evaluate only these ordered candidate pairs and properties. Use the given IDs for new and existing endpoints. A suggestion can be false. Rows are [subject ID, source mention, object ID, source mention, property labels].\n" +
          selection.pairs
            .map((p) =>
              JSON.stringify([p.subjectId, p.subject, p.objectId, p.object, p.properties.map((uri) => properties.get(uri)?.label ?? uri)]),
            )
            .join("\n")
      : "",
    true,
  );
  trace.proposed = review.proposed;
  trace.located = review.additions.length;
  const nodes = new Map(abox.individuals.map((n) => [n.id, n]));
  const classes = new Set(sub.classes.map((c) => c.uri));
  const pronoun = /^(?:it|he|she|they|them|him|her|his|its|their|this|that|these|those|who|which)$/iu;
  function ensureNode(id: string, type: string, label: string, quote: string): ABoxIndividual {
    const existing = nodes.get(id);
    if (existing) return existing;
    const node: ABoxIndividual = { id, classUri: type, label, sourceEvidence: quote, evidence: [{ quote, status: "unverified" }] };
    nodes.set(id, node);
    abox.individuals.push(node);
    return node;
  }
  for (const row of review.additions) {
    if (
      selection &&
      !selection.pairs.some((p) => p.subjectId === row.subjectId && p.objectId === row.objectId && p.properties.includes(row.propUri))
    )
      continue;
    if (
      selection &&
      ![
        [row.subjectId, row.subject],
        [row.objectId, row.object],
      ].every(
        ([id, name]) =>
          typeof name === "string" &&
          selection.entities
            .find((e) => e.id === id)
            ?.names.some((alias) => alias.localeCompare(name.trim(), undefined, { sensitivity: "accent" }) === 0),
      )
    )
      continue;
    const prop = properties.get(row.propUri);
    if (!prop || !shortlist.includes(prop.uri) || !classes.has(row.subjectType) || !classes.has(row.objectType)) continue;
    if (
      ![row.subject, row.object, row.subjectId, row.objectId].every((v) => typeof v === "string" && v.trim()) ||
      row.subjectId === row.objectId
    )
      continue;
    const head = nodes.get(row.subjectId),
      tail = nodes.get(row.objectId);
    if ((head && head.classUri !== row.subjectType) || (tail && tail.classUri !== row.objectType)) continue;
    if (!satisfies(tbox, prop.domain, [row.subjectType]) || !satisfies(tbox, prop.range, [row.objectType])) continue;
    if (head?.objectProperties?.some((e) => e.propUri === prop.uri && (e.targetId === row.objectId || prop.functional))) continue;
    const subject = sourceMention(row.subject.trim(), row.quote),
      object = sourceMention(row.object.trim(), row.quote);
    if (!subject || !object || pronoun.test(subject) || pronoun.test(object)) continue;
    const node = ensureNode(row.subjectId, row.subjectType, subject, row.quote);
    ensureNode(row.objectId, row.objectType, object, row.quote);
    (node.objectProperties ??= []).push({
      propUri: prop.uri,
      targetId: row.objectId,
      evidence: [{ quote: row.quote, status: "unverified", mentions: { subject, object } }],
    });
    trace.accepted++;
  }
  return { abox, trace, usage: review.usage };
}
