import { mintUri } from "../../../shared/ontology/uri.ts";
import type { ABoxResult } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { localName } from "../../../shared/ontology/iri.ts";
import type { GraphBackend } from "../../graphchat/backend.ts";
import type { SparqlRun } from "../../../shared/contracts/graphChat.ts";
import type { Passage } from "../../graphchat/turn.ts";

const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, " ");
const term = (s: string) => normalize(s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ")).replace(/^has /, "");
const safe = (iri: string) => /^[a-z][a-z0-9+.-]*:[^<>\s"{}|^\x60\\]+$/i.test(iri);
// Closed grammar. Only validated catalog IRIs can enter a query.
export function planLookup(question: string, abox: ABoxResult, schema: TBoxModel, base: string) {
  const text = question
    .trim()
    .replace(/\?\s+cite (?:the )?[\w -]+\.?$/i, "")
    .replace(/\?$/, "");
  const direct = /^(which|what|how many) ([\w -]+) does (.+?) have$/i.exec(text);
  const nested = /^what (?:is|are) the ([\w -]+?) of the ([\w -]+?) of (.+)$/i.exec(text);
  const reverse = /^what has (.+?) as (?:a |an |its )?([\w -]+)$/i.exec(text);
  if (!direct && !nested && !reverse) return;
  const name = direct?.[3] ?? nested?.[3] ?? reverse![1];
  const subjects = abox.individuals.filter((i) => normalize(i.label || i.id) === normalize(name));
  if (subjects.length !== 1) return;
  function resolve(label: string) {
    const matches = schema.objectProps.filter((p) =>
      [p.label, localName(p.uri)].some((s) => s && [term(s), term(s) + "s"].includes(term(label))),
    );
    if (matches.length === 1 && safe(matches[0].uri)) return matches[0].uri;
  }
  const property = resolve(direct?.[2] ?? nested?.[2] ?? reverse![2]);
  const second = nested && resolve(nested[1]);
  const subject = subjects[0];
  const iri = subject.iri || mintUri(base || schema.baseIri, subject.id);
  if (!property || !safe(iri) || (nested && !second)) return;
  const pattern = reverse
    ? `?value <${property}> <${iri}>`
    : second
      ? `<${iri}> <${property}> ?via . ?via <${second}> ?value`
      : `<${iri}> <${property}> ?value`;
  return {
    subject,
    property,
    second,
    reverse: !!reverse,
    count: direct?.[1].toLowerCase() === "how many",
    byId: new Map(abox.individuals.map((i) => [i.id, i])),
    query: `SELECT DISTINCT ?value ${second ? "?via " : ""}WHERE { ${pattern} } ORDER BY ?value LIMIT 51`,
  };
}

export async function lookupAnswer(
  plan: NonNullable<ReturnType<typeof planLookup>>,
  backend: GraphBackend,
  passages: Passage[],
  queryId: string,
) {
  const start = Date.now();
  const result = await backend.query(plan.query, { maxRows: 51 });
  if (!result.ok || !result.rows.length || result.total > 50 || backend.signal?.aborted) return;
  const run: SparqlRun = {
    id: queryId,
    purpose: "agent",
    repositoryId: backend.repositoryId,
    kind: "select",
    query: plan.query,
    ok: true,
    vars: result.vars,
    rows: result.rows,
    rowCount: result.total,
    durationMs: Date.now() - start,
  };
  const descriptions = await backend.describe(result.rows.map((row) => row.value.value));
  const sources = new Set<Passage>();
  const values = new Map<string, string>();
  function trace(from: typeof plan.subject | undefined, property: string, to: string | undefined) {
    if (!from || !to) return false;
    const links = from.objectProperties?.filter((o) => o.propUri === property && o.targetId === to);
    if (!links?.length) return false;
    for (const link of links)
      for (const ev of link.evidence ?? []) {
        if (ev.status !== "verified" || !ev.quote) continue;
        const source = passages.find(
          (p) =>
            p.chunk.documentId === ev.documentId &&
            p.runId === ev.runId &&
            (!ev.chunkId || p.chunk.id === ev.chunkId) &&
            p.chunk.text.includes(ev.quote),
        );
        if (source) sources.add(source);
      }
    return true;
  }
  if (result.rows.length !== result.total) return;
  for (const row of result.rows) {
    const uri = row.value.value;
    const id = backend.individualOf?.(uri);
    if (!id) return;
    if (plan.second) {
      const via = backend.individualOf?.(row.via.value);
      if (!via || !trace(plan.subject, plan.property, via) || !trace(plan.byId.get(via), plan.second, id)) return;
    } else if (plan.reverse ? !trace(plan.byId.get(id), plan.property, plan.subject.id) : !trace(plan.subject, plan.property, id)) return;
    values.set(uri, descriptions.get(uri)?.label || uri);
  }
  return { values: plan.count ? [String(values.size)] : [...values.values()], run, sources: [...sources] };
}
