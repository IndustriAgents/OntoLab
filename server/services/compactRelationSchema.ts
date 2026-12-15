import { localName } from "../../src/lib/ontology/iri.ts";
import type { TBoxModel } from "../../src/types/tbox.ts";

/** Short IDs are confined to the initial structured call. Downstream graph logic always sees canonical IRIs. */
export function compactRelationSchema(tbox: TBoxModel) {
  if (
    !tbox.classes.length ||
    !tbox.objectProps.length ||
    tbox.dataProps.length ||
    tbox.restrictions?.length ||
    Object.values(tbox.subClassOf).some((ps) => ps.length) ||
    tbox.classes.some((c) => c.disjointWith?.length || c.equivalentTo?.length) ||
    tbox.objectProps.some(
      (p) =>
        p.functional ||
        p.inverseOf ||
        p.characteristics?.length ||
        p.equivalentTo?.length ||
        p.disjointWith?.length ||
        p.subPropertyOf?.length,
    )
  )
    return;
  const full = new Map<string, string>(),
    short = new Map<string, string>();
  function namespace(terms: { uri: string }[]) {
    let prefix: string | undefined;
    for (const { uri } of terms) {
      const match = /^(.*[/#:])([a-zA-Z_][\w.-]*)$/.exec(uri);
      if (!match || (prefix !== undefined && prefix !== match[1]) || full.has(match[2])) return;
      prefix = match[1];
      full.set(match[2], uri);
      short.set(uri, match[2]);
    }
    return prefix;
  }
  const classPrefix = namespace(tbox.classes),
    propertyPrefix = namespace(tbox.objectProps);
  if (!classPrefix || !propertyPrefix) return;
  const classes = new Set(tbox.classes.map((c) => c.uri));
  if (tbox.objectProps.some((p) => [...p.domain, ...p.range].some((c) => !classes.has(c)))) return;
  const schema = {
    ...tbox,
    classes: tbox.classes.map((c) => ({ ...c, uri: short.get(c.uri)! })),
    objectProps: tbox.objectProps.map((p) => ({
      ...p,
      uri: short.get(p.uri)!,
      domain: p.domain.map((c) => short.get(c)!),
      range: p.range.map((c) => short.get(c)!),
    })),
    subClassOf: {},
  };
  const catalogue = [
    `Use the IDs below in classUri, subjectType, objectType and propUri. Class namespace: ${classPrefix} ; property namespace: ${propertyPrefix}.`,
    "Classes [ID, label, definition]:",
    ...schema.classes.map((c) => JSON.stringify([c.uri, c.label ?? "", c.comment ?? ""])),
    "Directed properties [ID, label, allowed subject types, allowed object types, definition]. Empty type lists allow any class.",
    ...schema.objectProps.map((p) => JSON.stringify([p.uri, p.label ?? "", p.domain, p.range, p.comment ?? ""])),
  ].join("\n");
  function decode(data: Record<string, unknown>) {
    function restore(rows: unknown, fields: string[], asLocalName = false) {
      if (!Array.isArray(rows)) return rows;
      return rows.map((row) => {
        if (!row || typeof row !== "object") return row;
        const out = { ...row };
        for (const field of fields) {
          const uri = full.get(row[field]);
          if (uri) out[field] = asLocalName ? localName(uri) : uri;
        }
        return out;
      });
    }
    return {
      ...data,
      ...(Array.isArray(data.proposedTerms) ? { proposedTerms: restore(data.proposedTerms, ["parent", "domain", "range"], true) } : {}),
      individuals: restore(data.individuals, ["classUri"]),
      relations: restore(data.relations, ["subjectType", "objectType", "propUri"]),
    };
  }
  return { schema, catalogue, decode, className: (uri: string) => short.get(uri) ?? localName(uri) };
}
