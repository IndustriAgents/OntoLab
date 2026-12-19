import type { ABoxIndividual, ABoxResult, EvidenceRef } from "../../../shared/contracts/abox.ts";
import type { TBoxModel } from "../../../shared/contracts/tbox.ts";
import { satisfies } from "../../../shared/ontology/hierarchy.ts";
import { XSD } from "../../../shared/ontology/iri.ts";

const months = "January February March April May June July August September October November December".split(" ");
const month = "(?:" + months.join("|") + ")";
const day = "(?:[12][0-9]|3[01]|0?[1-9])";
const fullDate = `(?:${day}\\s+${month}\\s+[0-9]{4}|${month}\\s+${day}\\s*,\\s*[0-9]{4})\\b`;
const birth = new RegExp(`^\\s*[;,]?\\s*(?:(born)\\s+)?(${fullDate})`, "i");
const death = new RegExp(`\\s+[–—-]\\s+(?:died\\s+)?(${fullDate})`, "i");
const wdt = "http://www.wikidata.org/prop/direct/";
const dateRole = new Map([
  [wdt + "P569", "birth"],
  [wdt + "P570", "death"],
  ...["http://schema.org/", "https://schema.org/"].flatMap((ns): [string, string][] => [
    [ns + "birthDate", "birth"],
    [ns + "deathDate", "death"],
  ]),
]);

function isoDate(surface: string) {
  const [a, b, year] = surface.toLowerCase().replace(/,/g, " ").trim().split(/\s+/);
  const numberFirst = /^\d+$/.test(a);
  const index = months.findIndex((m) => m.toLowerCase() === (numberFirst ? b : a)) + 1;
  const iso = [year, String(index).padStart(2, "0"), (numberFirst ? a : b).padStart(2, "0")].join("-");
  const parsed = new Date(iso + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : undefined;
}

function lifeDates(text: string) {
  const lead = /^([^()\n]+?)(\s*(?:\([^()\n]{1,200}\)\s*){1,2})(?=(?:is|was)\s+(?:a|an|the)\b)/i.exec(text.trimStart());
  if (!lead) return;
  for (const group of lead[2].matchAll(/\(([^()]*)\)/g)) {
    const born = birth.exec(group[1]);
    if (!born) continue;
    const died = death.exec(group[1].slice(born[0].length));
    if (!born[1] && !died) continue;
    const b = isoDate(born[2]),
      d = died && isoDate(died[1]);
    if (!b || (died && (!d || d < b))) continue;
    return {
      name: lead[1].trim(),
      quote: lead[0].trim(),
      birth: { surface: born[2], iso: b },
      death: died && d ? { surface: died[1], iso: d } : undefined,
    };
  }
}

/** Enrich only schema-mapped, missing dates on an unambiguous extracted person. */
export function addBiographyDates(abox: ABoxResult, schema: TBoxModel, text: string, known: ABoxIndividual[] = []) {
  const props = [...schema.objectProps, ...schema.dataProps].filter((p) => dateRole.has(p.uri));
  if (!props.length) return;
  const header = lifeDates(text);
  if (!header) return;
  const personTypes = schema.classes
    .filter((c) => /^(person|human)$/i.test(c.label ?? "") || /[/#](Person|Human)$/.test(c.uri))
    .map((c) => c.uri);
  if (!personTypes.length) return;
  const people = abox.individuals.filter(
    (n) => n.label === header.name && satisfies(schema, personTypes, [n.classUri, ...(n.additionalTypes ?? [])]),
  );
  if (people.length !== 1) return;
  const person = people[0];
  const prior = known.filter((n) => n.id === person.id);
  if (
    known.some(
      (n) => n.label === header.name && n.id !== person.id && satisfies(schema, personTypes, [n.classUri, ...(n.additionalTypes ?? [])]),
    )
  )
    return;
  for (const prop of props) {
    const date = dateRole.get(prop.uri) === "birth" ? header.birth : header.death;
    if (!date || !satisfies(schema, prop.domain, [person.classUri, ...(person.additionalTypes ?? [])])) continue;
    if ([person, ...prior].some((n) => [...(n.objectProperties ?? []), ...(n.dataProperties ?? [])].some((e) => e.propUri === prop.uri)))
      continue;
    if (prop.range.length !== 1) continue;
    const evidence: EvidenceRef[] = [
      { quote: header.quote, status: "unverified", mentions: { subject: header.name, object: date.surface } },
    ];
    const [range] = prop.range;
    if (prop.kind === "data") {
      if (range === XSD + "date") (person.dataProperties ??= []).push({ propUri: prop.uri, value: date.iso, datatype: range, evidence });
      continue;
    }
    if (!schema.classes.some((c) => c.uri === range && /^(time|date|point in time)$/i.test(c.label ?? ""))) continue;
    const all = [...abox.individuals, ...known];
    const matches = all.filter((n) => n.classUri === range && (n.label === date.surface || n.label === date.iso));
    if (new Set(matches.map((n) => n.id)).size > 1) continue;
    let target = matches[0];
    if (!target) {
      const base = "date_" + date.iso.replace(/-/g, "_");
      let id = base;
      for (let i = 2; all.some((n) => n.id === id); i++) id = base + "_" + i;
      target = {
        id,
        label: date.surface,
        classUri: range,
        sourceEvidence: header.quote,
        evidence: [{ quote: header.quote, status: "unverified" }],
      };
      abox.individuals.push(target);
    }
    (person.objectProperties ??= []).push({ propUri: prop.uri, targetId: target.id, evidence });
  }
}
