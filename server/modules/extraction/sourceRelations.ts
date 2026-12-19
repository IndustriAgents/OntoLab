import type { ABoxIndividual, ExtractDoc } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";

type Raw = Record<string, unknown>;
const isRecord = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");

const escapePattern = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = /^[\p{L}\p{M}\p{N}_]+$/u;

/** Return the original span. Only whitespace adjacent to punctuation may disappear. */
export function sourceMention(mention: string, passage: string): string | undefined {
  const tokens = mention.match(/[\p{L}\p{M}\p{N}_]+|[^\s]/gu) ?? [];
  const pattern = tokens
    .map((token, i) => {
      const gap = i === 0 ? "" : word.test(token) && word.test(tokens[i - 1]) ? "\\s+" : "\\s*";
      return gap + escapePattern(token);
    })
    .join("");
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${pattern}(?![\\p{L}\\p{M}\\p{N}_])`, "iu").exec(passage)?.[0];
}

/** A title's middle initial can identify one expanded name in a located passage. */
function titleMention(mention: string, doc: ExtractDoc, quote: string): string | undefined {
  if (mention !== doc.name || !doc.text.includes(quote)) return;
  const name = /^(\p{Lu}[\p{L}’'-]+) (\p{Lu})\. (\p{Lu}[\p{L}’'-]+)$/u.exec(mention);
  if (!name) return;
  const pattern = `(?<![\\p{L}\\p{N}_])${escapePattern(name[1])}\\s+${name[2]}[\\p{L}’'-]+\\s+${escapePattern(name[3])}(?![\\p{L}\\p{N}_])`;
  const forms = new Set(doc.text.match(new RegExp(pattern, "gu")) ?? []);
  const [form] = forms;
  return forms.size === 1 && quote.includes(form) ? form : undefined;
}

/** Assemble the graph only after the model has enumerated the passage's directed assertions. */
export function assembleSourceRelations(raw: unknown, rows: unknown, tbox: TBoxModel, docs: ExtractDoc[], known: ABoxIndividual[] = []) {
  if (!Array.isArray(rows)) throw new Error("Missing structured source relations");
  const individuals: Raw[] = Array.isArray(raw)
    ? raw
        .filter(isRecord)
        .map((i) => ({ ...i, ...(Array.isArray(i.objectProperties) ? { objectProperties: [...i.objectProperties] } : {}) }))
    : [];
  const nodes = new Map(individuals.map((i) => [text(i.id), i]));
  const knownTypes = new Map(known.map((i) => [i.id, i.classUri]));
  const types = new Set(tbox.classes.map((c) => c.uri));
  const properties = new Set(tbox.objectProps.map((p) => p.uri));
  const emitted = new Set<string>();
  const rejected: { index: number; reason: string }[] = [];
  let dropped = 0;
  function node(id: string, classUri: string, label: string, quote: string) {
    const existing = nodes.get(id);
    if (existing) return existing;
    const created: Raw = { id, classUri, label, sourceEvidence: quote };
    individuals.push(created);
    nodes.set(id, created);
    return created;
  }
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row)) {
      rejected.push({ index, reason: "Malformed candidate" });
      dropped++;
      continue;
    }
    const subject = text(row.subject),
      object = text(row.object),
      quote = text(row.quote);
    const sid = text(row.subjectId),
      oid = text(row.objectId);
    const st = text(row.subjectType),
      ot = text(row.objectType),
      propUri = text(row.propUri);
    const compatible = (id: string, cls: string) => {
      const current = nodes.get(id)?.classUri ?? knownTypes.get(id);
      return id && types.has(cls) && (!current || cls === current);
    };
    if (
      !subject ||
      !object ||
      !quote ||
      !properties.has(propUri) ||
      !compatible(sid, st) ||
      !compatible(oid, ot) ||
      (sid === oid && st !== ot)
    ) {
      rejected.push({ index, reason: "Unknown property, missing evidence or conflicting endpoint identity" });
      dropped++;
      continue;
    }
    let mentions: { subject: string; object: string } | undefined;
    // The usual workflow sends one chunk. For a multi-document request bind both names
    // to the document containing the quotation so occurrences cannot cross documents.
    for (const doc of docs) {
      if (docs.length > 1 && !doc.text.includes(quote)) continue;
      const s = sourceMention(subject, doc.text) ?? titleMention(subject, doc, quote),
        o = sourceMention(object, doc.text) ?? titleMention(object, doc, quote);
      if (s && o) {
        mentions = { subject: s, object: o };
        break;
      }
    }
    if (!mentions) {
      rejected.push({ index, reason: "Source mention not located" });
      dropped++;
      continue;
    }
    const key = JSON.stringify([sid, propUri, oid, quote, mentions.subject, mentions.object]);
    if (emitted.has(key)) continue;
    emitted.add(key);
    const head = node(sid, st, mentions.subject, quote);
    node(oid, ot, mentions.object, quote);
    const edges = Array.isArray(head.objectProperties) ? head.objectProperties : [];
    edges.push({ propUri, targetId: oid, quote, mentions, ...(Array.isArray(row.moreQuotes) ? { moreQuotes: row.moreQuotes } : {}) });
    head.objectProperties = edges;
  }
  return { individuals, dropped, rejected };
}
