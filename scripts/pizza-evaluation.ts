// For these fixtures each expected type occurs exactly once per file.
// Do not use this matching rule on arbitrary graphs.

import type { ABoxResult } from "../shared/contracts/abox";
import { localName } from "../shared/ontology/iri";
import { cases } from "./pizza-menus";
type Node = { doc: string; id: string; type: string; label: string; quote: string };
type Link = { doc: string; from: string; property: string; to: string; quote: string };
type Usage = { input_tokens: number; output_tokens: number; cached_input_tokens?: number; cache_read_input_tokens?: number };
export type RecordData = {
  name: keyof typeof cases;
  method: string;
  ms: number;
  usage: Usage;
  text: string;
  calls: Usage[];
  results: { doc: string; abox: ABoxResult; pairReview?: unknown[] }[];
};
export function evaluate(r: RecordData) {
  const nodes: Node[] = [],
    links: Link[] = [];
  if (r.method === "direct") {
    const data = JSON.parse(r.text);
    nodes.push(...data.nodes);
    links.push(...data.links);
  } else
    for (const { doc, abox } of r.results) {
      for (const i of abox.individuals) {
        nodes.push({
          doc,
          id: i.id,
          label: i.label ?? i.id,
          type: localName(i.classUri),
          quote: i.evidence?.[0]?.quote ?? i.sourceEvidence ?? "",
        });
        for (const p of i.objectProperties ?? [])
          links.push({ doc, from: i.id, to: p.targetId, property: localName(p.propUri), quote: p.evidence?.[0]?.quote ?? "" });
      }
    }
  const expected = new Set<string>();
  const files = ["lunch.md", "dinner.md"];
  for (const [doc, cls, base, ...toppings] of [
    ["lunch.md", "Margherita", "ThinAndCrispyBase", "MozzarellaTopping", "TomatoTopping"],
    [
      "dinner.md",
      "American",
      "DeepPanBase",
      "MozzarellaTopping",
      "PeperoniSausageTopping",
      ...(r.name === "original" ? ["TomatoTopping"] : []),
    ],
  ]) {
    expected.add(doc + " " + cls);
    for (const type of [base, ...toppings]) {
      expected.add(doc + " " + type);
      expected.add([doc, cls, type === base ? "hasBase" : "hasTopping", type].join(" "));
    }
  }
  const key = (doc: string, id: string) => nodes.find((n) => n.doc === doc && n.id === id)?.type;
  const actual = [
    ...nodes.map((n) => n.doc + " " + n.type),
    ...links.map((l) => [l.doc, key(l.doc, l.from), l.property, key(l.doc, l.to)].join(" ")),
  ];
  const extra = actual.filter((k) => !expected.delete(k));
  const usage = r.calls ?? [r.usage];
  const missingQuote = [...nodes, ...links].filter((f) => !f.quote || !cases[r.name][files.indexOf(f.doc)]?.includes(f.quote));
  const weakTypeQuotes = nodes.filter((n) => ["American", "Margherita"].includes(n.type) && !n.quote.includes(n.type)).map((n) => n.type);
  const weakLinks = links.filter((link) => {
    const target = key(link.doc, link.to);
    const word: Record<string, RegExp> = {
      ThinAndCrispyBase: /thin and crispy/i,
      DeepPanBase: /deep pan/i,
      TomatoTopping: /tomato/i,
      MozzarellaTopping: /mozzarella/i,
      PeperoniSausageTopping: /pepperoni sausage/i,
    };
    return !target || !word[target]?.test(link.quote) || /not included/i.test(link.quote);
  });
  return {
    menu: r.name,
    method: r.method,
    seconds: r.ms / 1000,
    calls: usage.length,
    input: usage.reduce((a, b) => a + b.input_tokens, 0),
    cached: usage.reduce((a, b) => a + (b.cached_input_tokens ?? b.cache_read_input_tokens ?? 0), 0),
    output: usage.reduce((a, b) => a + b.output_tokens, 0),
    matched: actual.length - extra.length,
    missing: [...expected],
    extra,
    duplicateIds: nodes.length - new Set(nodes.map((n) => n.id)).size,
    unlocated: missingQuote.length,
    weakTypeQuotes,
    weakLinks: weakLinks.length,
    reviewAdditions: r.results?.map((d) => d.pairReview?.length),
  };
}

export function accurate(r: ReturnType<typeof evaluate>) {
  return !r.missing.length && !r.extra.length && !r.duplicateIds && !r.unlocated && !r.weakTypeQuotes.length && !r.weakLinks;
}
