import { correctRelationDirection } from "../server/modules/extraction/relationDirection.ts";
import { describe, expect, it } from "vitest";
import { addBiographyDates } from "../research/eval/archived/biographyDates.ts";
import type { ABoxIndividual, ABoxResult } from "../shared/contracts/abox.ts";
import type { TBoxModel, TBoxProperty } from "../shared/contracts/tbox.ts";

const person = "urn:kind:person",
  time = "urn:kind:time",
  wdt = "http://www.wikidata.org/prop/direct/";
function prop(id: string, domain = [person], range = [time]): TBoxProperty {
  return { uri: wdt + id, domain, range, kind: "object" };
}
const schema: TBoxModel = {
  baseIri: "urn:test:",
  prefixes: {},
  subClassOf: {},
  classes: [
    { uri: person, label: "person" },
    { uri: time, label: "time" },
  ],
  dataProps: [],
  objectProps: [prop("P569"), prop("P570")],
};
const ada = (): ABoxIndividual => ({ id: "a", classUri: person, label: "Ada Bell" });
const graph = (): ABoxResult => ({ individuals: [ada()] });
describe("source-grounded biography dates", () => {
  it("adds each mapped role once with the exact source span and respects occupied IDs", () => {
    const g = graph();
    g.individuals.push({ id: "date_1900_11_02", classUri: person, label: "Else" });
    const doc = "Ada Bell ( November 2 , 1900 – 9 March 1980 ) was an author.";
    addBiographyDates(g, schema, doc);
    addBiographyDates(g, schema, doc);
    const edges = g.individuals[0].objectProperties!;
    expect(edges.map((e) => e.propUri)).toEqual([wdt + "P569", wdt + "P570"]);
    expect(edges[0].targetId).not.toBe("date_1900_11_02");
    expect(edges[0].evidence?.[0].quote).toBe("Ada Bell ( November 2 , 1900 – 9 March 1980 )");
  });
  it.each([
    "Ada Bell ( 12 March 1940 ) was a writer.",
    "Ada Bell ( born 31 February 1999 ) is an author.",
    "Ada Bell ( 1 May 1991 – 9 May 1989 ) was an author.",
  ])("abstains for %s", (doc) => {
    const g = graph();
    addBiographyDates(g, schema, doc);
    expect(g.individuals).toEqual([ada()]);
  });
  it("respects earlier conflicting dates and ambiguous people", () => {
    const g = graph(),
      doc = "Ada Bell ( born 12 March 1940 ) is an author.";
    addBiographyDates(g, schema, doc, [{ ...ada(), objectProperties: [{ propUri: wdt + "P569", targetId: "other" }] }]);
    expect(g.individuals).toEqual([ada()]);
    g.individuals.push({ ...ada(), id: "second" });
    addBiographyDates(g, schema, doc);
    expect(g.individuals[0].objectProperties).toBeUndefined();
  });
  it("uses an ISO lexical value for a mapped literal date", () => {
    const g = graph();
    const literal = {
      uri: "https://schema.org/birthDate",
      kind: "data" as const,
      domain: [person],
      range: ["http://www.w3.org/2001/XMLSchema#date"],
    };
    addBiographyDates(g, { ...schema, objectProps: [], dataProps: [literal] }, "Ada Bell ( born 2 November 1900 ) was a writer.");
    expect(g.individuals[0].dataProperties?.[0].value).toBe("1900-11-02");
  });
});

describe("source-grounded relation direction", () => {
  const org = "urn:kind:org",
    work = "urn:kind:work";
  const tb = { ...schema, objectProps: [prop("P175", [work], [org]), prop("P112", [work], [person])] };
  const doc =
    "The Aces are a band from Leeds.\n\nThe Aces have toured Europe.\n\nThey played in London.\n\nThey released two singles: Rain and Sun.";
  function backwards() {
    return {
      individuals: [
        {
          id: "band",
          classUri: org,
          label: "The Aces",
          objectProperties: [
            {
              propUri: wdt + "P175",
              targetId: "song",
              evidence: [
                {
                  quote: "They released two singles: Rain and Sun.",
                  status: "unverified" as const,
                  mentions: { subject: "The Aces", object: "Rain" },
                },
              ],
            },
          ],
        },
        { id: "song", label: "Rain", classUri: work },
      ],
    } as ABoxResult;
  }
  it("reverses an enumerated work with unambiguous band context and preserves a locatable citation", () => {
    const g = backwards();
    correctRelationDirection(g, tb, doc);
    correctRelationDirection(g, tb, doc);
    expect(g.individuals[0].objectProperties).toHaveLength(0);
    const edge = g.individuals[1].objectProperties?.[0];
    expect(edge?.targetId).toBe("band");
    expect(edge?.evidence?.[0].mentions).toEqual({ subject: "Rain", object: "The Aces" });
    expect(doc).toContain(edge?.evidence?.[0].quote);
  });
  it("abstains after a topic change or a conflicting citation", () => {
    const g = backwards();
    correctRelationDirection(g, tb, doc.replace("They played in London.", "The Jets played in London."));
    expect(g.individuals[0].objectProperties).toHaveLength(1);
    g.individuals[0].objectProperties![0].evidence!.push({ status: "unverified", quote: "They toured together." });
    correctRelationDirection(g, tb, doc);
    expect(g.individuals[0].objectProperties).toHaveLength(1);
  });
  it.each([
    ["Ada Bell was the founder of the Cup.", true],
    ["Ada Bell never founded the Cup.", false],
    ["Ada Bell founded the Cup Foundation.", false],
  ])("requires a directional founder cue in %s", (quote, flip) => {
    const g: ABoxResult = {
      individuals: [
        {
          ...ada(),
          objectProperties: [
            {
              propUri: wdt + "P112",
              targetId: "cup",
              evidence: [{ quote: quote as string, status: "unverified", mentions: { subject: "Ada Bell", object: "Cup" } }],
            },
          ],
        },
        { id: "cup", classUri: work, label: "Cup" },
      ],
    };
    correctRelationDirection(g, tb, quote as string);
    expect(g.individuals[1].objectProperties?.length ?? 0).toBe(flip ? 1 : 0);
  });
});
