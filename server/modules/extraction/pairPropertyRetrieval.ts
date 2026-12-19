import { satisfies } from "../../../shared/ontology/hierarchy.ts";
import type { ABoxResult, ExtractDoc } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { cosine, type Embedder } from "../../ml/embeddings.ts";
import { sourceMention } from "./sourceRelations.ts";
import { vectorsFor } from "./schemaRetrieval.ts";

interface Entity {
  id: string;
  type?: string;
  names: Set<string>;
  occurrences: Map<number, string>;
}

export interface ReviewPair {
  subjectId: string;
  objectId: string;
  subject: string;
  object: string;
  properties: string[];
}

// Get surface forms from the extraction draft and its edge evidence. A capitalized
// source span can introduce a new endpoint, whose type the reviewer must then establish.
function sourceEntities(base: ABoxResult, sentences: string[]) {
  const entities = new Map<string, Entity>();
  for (const n of base.individuals) {
    entities.set(n.id, { id: n.id, type: n.classUri, names: new Set(n.label ? [n.label] : []), occurrences: new Map() });
  }
  for (const n of base.individuals) {
    for (const edge of n.objectProperties ?? []) {
      for (const ref of edge.evidence ?? []) {
        if (!ref.mentions) continue;
        entities.get(n.id)?.names.add(ref.mentions.subject);
        entities.get(edge.targetId)?.names.add(ref.mentions.object);
      }
    }
  }
  const spans =
    /\b(?:\p{Lu}[\p{L}\p{M}\d’'-]*)(?:\s+(?:(?:of|the|and|de|van)\s+)?\p{Lu}[\p{L}\p{M}\d’'-]*){0,6}\b|\b(?:1[5-9]|20)\d{2}\b/gu;
  let sequence = 0;
  for (const [i, sentence] of sentences.entries()) {
    for (const e of entities.values()) {
      for (const name of e.names) {
        const match = name && sourceMention(name, sentence);
        if (match) {
          e.occurrences.set(i, match);
          break;
        }
      }
    }
    for (const [raw] of sentence.matchAll(spans)) {
      const name = raw.replace(/^The\s+/, "");
      if (
        entities.size >= 160 ||
        name.length < 2 ||
        /^(The|This|His|Her|He|She|They|It|In|On|After|During|However|There|Its|An|Born|As|At|From|With)$/iu.test(name)
      )
        continue;
      if ([...entities.values()].some((e) => e.occurrences.has(i) && sourceMention(name, e.occurrences.get(i)!))) continue;
      let id: string;
      do {
        id = "source_span_" + ++sequence;
      } while (entities.has(id));
      entities.set(id, { id, names: new Set([name]), occurrences: new Map([[i, name]]) });
    }
  }
  return [...entities.values()].filter((e) => e.occurrences.size);
}

export async function pairPropertyRetrieval(base: ABoxResult, tbox: TBoxModel, doc: ExtractDoc, embedder: Embedder, schemaKey: string) {
  const sentences = doc.text
    .split(/\n+|(?<=[.!?])\s+(?=[\p{Lu}"“])/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const entities = sourceEntities(base, sentences);
  const existing = new Set(
    base.individuals.flatMap((n) => (n.objectProperties ?? []).map((p) => JSON.stringify([n.id, p.propUri, p.targetId]))),
  );
  const candidates = [];
  for (const head of entities) {
    for (const tail of entities) {
      if (head === tail) continue;
      let best: { distance: number; subject: string; object: string; passage: string } | undefined;
      for (const [i, subject] of head.occurrences) {
        for (const j of [i, i - 1, i + 1]) {
          const object = tail.occurrences.get(j);
          if (!object) continue;
          const passage = sentences.slice(Math.min(i, j), Math.max(i, j) + 1).join(" ");
          const distance = Math.abs(i - j) * 10000 + Math.abs(passage.indexOf(subject) - passage.indexOf(object));
          if (!best || distance < best.distance) best = { distance, subject, object, passage };
        }
      }
      if (!best) continue;
      const allowed = tbox.objectProps.flatMap((p, index) =>
        (!head.type || satisfies(tbox, p.domain, [head.type])) &&
        (!tail.type || satisfies(tbox, p.range, [tail.type])) &&
        !existing.has(JSON.stringify([head.id, p.uri, tail.id]))
          ? [index]
          : [],
      );
      if (allowed.length) candidates.push({ head, tail, allowed, ...best });
    }
  }
  const local = candidates.sort((a, b) => a.distance - b.distance).slice(0, 128);
  const pairs: ReviewPair[] = [];
  if (local.length) {
    const terms = await vectorsFor(tbox, embedder, schemaKey);
    const contexts = await embedder.embed(local.map((p) => p.subject + " → " + p.object + ". " + p.passage.slice(0, 1000)));
    const rankings = local
      .map((p, i) => {
        const ranked = p.allowed
          .map((index) => ({
            uri: tbox.objectProps[index].uri,
            score: cosine(contexts[i], terms[tbox.classes.length + index]),
          }))
          .sort((a, b) => b.score - a.score);
        return { p, ranked };
      })
      .sort((a, b) => b.ranked[0].score - a.ranked[0].score);
    const used = new Set<string>();
    for (const { p, ranked } of rankings) {
      const props = ranked.slice(0, 3).filter((r) => {
        if (used.size >= 24 && !used.has(r.uri)) return false;
        used.add(r.uri);
        return true;
      });
      if (props.length)
        pairs.push({
          subjectId: p.head.id,
          objectId: p.tail.id,
          subject: p.subject,
          object: p.object,
          properties: props.map((r) => r.uri),
        });
      if (pairs.length === 24) break;
    }
  }
  return { pairs, entities: entities.map((e) => ({ id: e.id, names: [...new Set(e.occurrences.values())] })) };
}
