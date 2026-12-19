import { beforeEach, expect, it, vi } from "vitest";
const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../server/integrations/llm/structured.ts", () => ({ callStructured: call }));
import { extractABox } from "../research/eval/archived/extract.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import { resolveEvidence } from "../server/modules/evidence/evidence.ts";
const tbox = parseTBox(
  "@prefix :<urn:test:>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Tool a owl:Class. :version a owl:DatatypeProperty.",
);
beforeEach(() => call.mockReset());
it("removes an inherited unlocated title before quote repair while retaining the located prior assertion", async () => {
  const schema = parseTBox(
    "@prefix :<https://test.example/#>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Study a owl:Class. :title a owl:DatatypeProperty.",
  );
  const prior = {
    individuals: [
      {
        id: "study",
        classUri: "https://test.example/#Study",
        dataProperties: [
          {
            propUri: "https://test.example/#title",
            value: "Wrapped Study Title ∗",
            datatype: "http://www.w3.org/2001/XMLSchema#string",
            evidence: [{ quote: "Wrapped Study\nTitle ∗", documentId: "paper", status: "verified" as const }],
          },
        ],
      },
    ],
  };
  call.mockResolvedValueOnce({
    data: {
      individuals: [
        {
          id: "study",
          classUri: "https://test.example/#Study",
          sourceEvidence: "This paper introduces the method.",
          dataProperties: [
            {
              propUri: "https://test.example/#title",
              value: "Wrapped Study Title",
              datatype: "http://www.w3.org/2001/XMLSchema#string",
              quote: "Wrapped Study Title",
            },
          ],
        },
      ],
    },
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const result = await extractABox(
    {
      tbox: schema,
      documents: [{ name: "abstract", text: "This paper introduces the method." }],
      requireEvidence: true,
      knownIndividuals: prior,
      assertionSubjects: prior,
    },
    { provider: "gemini", model: "gemini-3.8-flash" },
  );
  expect(call).toHaveBeenCalledTimes(1);
  expect(result.abox.individuals[0].dataProperties).toEqual([]);
  expect(result.notes.join(" ")).toContain("Omitted unlocated duplicate title");
  expect(prior.individuals[0].dataProperties).toHaveLength(1);
});
it("repairs summary-derived quotes and requires an assertion's own quote", async () => {
  const first = {
    individuals: [
      {
        id: "tool",
        classUri: "urn:test:Tool",
        sourceEvidence: "A generated summary",
        dataProperties: [{ propUri: "urn:test:version", value: "2" }],
      },
    ],
  };
  const second = {
    repairs: [
      { id: "E1", located: true, document: 1, firstLine: 1, lastLine: 1 },
      { id: "E2", located: true, document: 1, firstLine: 1, lastLine: 1 },
    ],
  };
  call
    .mockResolvedValueOnce({ data: first, usage: { input_tokens: 10, output_tokens: 5 } })
    .mockResolvedValueOnce({ data: second, usage: { input_tokens: 20, output_tokens: 7 } });
  const result = await extractABox(
    { tbox, documents: [{ name: "paper", text: "The tool is version 2." }], context: "A generated summary", requireEvidence: true },
    { provider: "gemini", model: "gemini-3.8-flash" },
  );
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[0][0].schema.properties.individuals.items.properties.dataProperties.items.required).toContain("quote");
  expect(result.abox.individuals[0].dataProperties?.[0].evidence?.[0].quote).toBe("The tool is version 2.");
  expect(result.usage).toMatchObject({ input_tokens: 30, output_tokens: 12 });
  expect(result.notes.join(" ")).toContain("repair requested for 2 assertions");
});
it("bounds repairs and leaves unsupported output visible for review", async () => {
  call.mockResolvedValue({
    data: { individuals: [{ id: "tool", classUri: "urn:test:Tool", sourceEvidence: "Invented quotation" }] },
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const result = await extractABox(
    { tbox, documents: [{ name: "paper", text: "Only source text." }], requireEvidence: true },
    { provider: "gemini", model: "gemini-3.8-flash" },
  );
  expect(call).toHaveBeenCalledTimes(2);
  expect(result.notes.join(" ")).toContain("repair incomplete");
  expect(result.abox.individuals[0].evidence?.[0].status).toBe("unverified");
});
it("locates a later-page quote in a multi-page chunk with UTF-16 offsets", () => {
  const text = "🧪 First page.\nSecond page: tool version 2.";
  const start = text.indexOf("Second");
  const out = resolveEvidence(
    { individuals: [{ id: "t", classUri: "urn:test:Tool", sourceEvidence: "tool version 2" }] },
    {
      documentId: "d",
      chunk: { id: "c", projectId: "p", documentId: "d", ordinal: 0, start: 0, end: text.length, text, page: 1, pageEnd: 2 },
      pages: [
        { page: 1, start: 0, end: start },
        { page: 2, start, end: text.length },
      ],
    },
  );
  const ref = out.individuals[0].evidence![0];
  expect(ref.page).toBe(2);
  expect(text.slice(ref.start, ref.end)).toBe("tool version 2");
});

it("matches PDF-wrapped identifiers and dates without changing digits or inline hyphens", async () => {
  const { locateQuote } = await import("../shared/domain/sourceQuote.ts");
  const text = "For DateAnd-\nTimeOfDayDataType, the date is LD#2177-11-\n30. Real-time control.";
  const hit = locateQuote("For DateAndTimeOfDayDataType, the date is LD#2177-11-30.", text);
  expect(hit).toEqual({ start: 0, end: text.indexOf(" Real-time") });
  expect(locateQuote("LD#2177-11-31", text)).toBeNull();
  expect(locateQuote("LD#21771130", text)).toBeNull();
  expect(locateQuote("Realtime control", text)).toBeNull();
});

it("does not mark a partial quote located when an elided segment was invented", async () => {
  const { locateQuote } = await import("../shared/domain/sourceQuote.ts");
  const text = "The test used room temperature and the method needs evaluation.";
  expect(locateQuote("The test used room temperature … showed a 99% improvement", text)).toBeNull();
  expect(locateQuote("The test used room temperature … invented middle … method needs evaluation", text)).toBeNull();
  expect(locateQuote("The test used room temperature … method needs evaluation", text)).toMatchObject({ start: 0, end: text.length - 1 });
});

it("repairs a cross-page quotation by copying the complete original range, preserving the claim", async () => {
  const text = "The test evaluates correspond-\nLicensed footer\n\nFigure caption\ning input values.";
  const original = "The test evaluates corresponding input values.";
  call
    .mockResolvedValueOnce({
      data: { individuals: [{ id: "tool", classUri: "urn:test:Tool", sourceEvidence: original }] },
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    .mockResolvedValueOnce({
      data: { repairs: [{ id: "E1", located: true, document: 1, firstLine: 1, lastLine: 5 }] },
      usage: { input_tokens: 2, output_tokens: 2 },
    });
  const result = await extractABox(
    { tbox, documents: [{ name: "paper", text }], requireEvidence: true },
    { provider: "gemini", model: "gemini-3.8-flash" },
  );
  expect(result.abox.individuals[0].id).toBe("tool");
  expect(result.abox.individuals[0].evidence?.[0]).toEqual({ quote: text, status: "unverified" });
  const located = resolveEvidence(result.abox, {
    documentId: "doc",
    chunk: { id: "c", projectId: "p", documentId: "doc", ordinal: 0, start: 0, end: text.length, text },
  });
  expect(located.individuals[0].evidence?.[0]).toMatchObject({ start: 0, end: text.length, quote: text, status: "verified" });
  expect(result.notes.join(" ")).toContain(JSON.stringify(original));
  expect(call).toHaveBeenCalledTimes(2);
});

it.each([
  [{ id: "E1", located: true, document: 2, firstLine: 1, lastLine: 1 }],
  [{ id: "E1", located: true, document: 1, firstLine: 0, lastLine: 99 }],
  [{ id: "E1", located: false, document: 1, firstLine: 1, lastLine: 1 }],
  [
    { id: "E1", located: true, document: 1, firstLine: 1, lastLine: 1 },
    { id: "E1", located: true, document: 1, firstLine: 1, lastLine: 1 },
  ],
])("rejects invalid, duplicate or unsupported repair coordinates: %j", async (...repairs) => {
  call
    .mockResolvedValueOnce({
      data: { individuals: [{ id: "tool", classUri: "urn:test:Tool", sourceEvidence: "Invented quotation" }] },
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    .mockResolvedValueOnce({ data: { repairs }, usage: { input_tokens: 1, output_tokens: 1 } });
  const result = await extractABox(
    { tbox, documents: [{ name: "paper", text: "The actual source." }], requireEvidence: true },
    { provider: "gemini", model: "gemini-3.8-flash" },
  );
  expect(result.abox.individuals[0].evidence?.[0].quote).toBe("Invented quotation");
  expect(result.notes.join(" ")).toContain("repair incomplete");
});

it("retains each list member's source mentions when merging into canonical entities", async () => {
  const { mergeAboxes } = await import("../shared/ontology/aboxMerge.ts");
  const schema = parseTBox("@prefix :<urn:test:>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Tool a owl:Class. :Task a owl:Class. :supports a owl:ObjectProperty.");
  const quote = "Ada and Bo support QA.";
  const prior = { individuals: [{ id: "qa", label: "Quality assurance", classUri: "urn:test:Task" }] };
  const row = (tool: string) => ({
    subject: tool, subjectId: tool.toLowerCase(), subjectType: "urn:test:Tool", propUri: "urn:test:supports",
    object: "QA", objectId: "qa", objectType: "urn:test:Task", quote,
  });
  const rows = [row("Ada"), row("Bo"), row("invented"), row("Ad")];
  call.mockResolvedValueOnce({ data: { individuals: [], relations: rows }, usage: { input_tokens: 40, output_tokens: 50 } });
  const result = await extractABox({ documents: [{ name: "test", text: quote }], tbox: schema, requireEvidence: true, knownIndividuals: prior }, { provider: "mock", model: "mock-1" });
  expect(result.relationTrace).toEqual({ candidates: rows, droppedBeforeConformance: 2 });
  const located = resolveEvidence(result.abox, { documentId: "d", chunk: null, documentText: quote });
  const graph = mergeAboxes([prior, located]).abox;
  expect(graph.individuals).toHaveLength(3);
  expect(graph.individuals.find((i) => i.id === "qa")?.label).toBe("Quality assurance");
  for (const name of ["Ada", "Bo"]) {
    const edges = graph.individuals.find((i) => i.label === name)?.objectProperties;
    expect(edges).toHaveLength(1);
    expect(edges?.[0]).toMatchObject({ targetId: "qa", propUri: "urn:test:supports",
      evidence: [{ quote, status: "verified", mentions: { subject: name, object: "QA" } }] });
  }
});

it("retains two differently worded mentions that share one canonical edge and quotation", async () => {
  const { mergeEvidence } = await import("../shared/ontology/aboxMerge.ts");
  const source = { status: "verified" as const, documentId: "paper", chunkId: "c1", start: 5, end: 48, quote: "LP (linear programming) supports scheduling." };
  const full = { ...source, mentions: { subject: "linear programming", object: "scheduling" } };
  const alias = { ...source, mentions: { subject: "LP", object: "scheduling" } };
  expect(mergeEvidence([full], [alias, full])).toEqual([full, alias]);
});

it("grounds tokenized punctuation and a unique title expansion without changing source text", async () => {
  const { assembleSourceRelations } = await import("../server/modules/extraction/sourceRelations.ts");
  const schema = parseTBox("@prefix :<urn:test:>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Entity a owl:Class. :p a owl:ObjectProperty.");
  const quote = "Clara Marie Bell was born on May 1 , 1980.";
  const row = { subject: "Clara M. Bell", subjectId: "bell", subjectType: "urn:test:Entity", propUri: "urn:test:p",
    object: "May 1, 1980", objectType: "urn:test:Entity", objectId: "date", quote };
  const doc = { name: "Clara M. Bell", text: quote };
  const assemble = (text: string, r = row) => assembleSourceRelations([], [r], schema, [{ ...doc, text }]);
  expect(assemble(quote).individuals[0].objectProperties).toMatchObject([{ mentions: { subject: "Clara Marie Bell", object: "May 1 , 1980" } }]);
  expect(assemble(quote + " Clara May Bell also attended.").dropped).toBe(1);
  expect(assemble(quote, { ...row, quote: "Clara visited in spring." }).dropped).toBe(1);
  expect(assemble(quote, { ...row, object: "May 1, 1981" }).dropped).toBe(1);
});

it.each([true, false])("preserves grounded first-pass edges with relation-pair review set to %s", async (reviewRelationPairs) => {
  const schema = parseTBox("@prefix :<urn:test:>. @prefix owl:<http://www.w3.org/2002/07/owl#>. :Person a owl:Class. :knows a owl:ObjectProperty.");
  const quote = "Ana knows Bea and Cal.";
  const row = { subject: "Ana", subjectId: "ana", subjectType: "urn:test:Person", propUri: "urn:test:knows",
    object: "Bea", objectId: "bea", objectType: "urn:test:Person", quote };
  const good = { ...row, object: "Cal", objectId: "cal" };
  const invented = { ...row, subject: "Cal", subjectId: "cal", quote: "Cal knows Bea." };
  const usage = { input_tokens: 10, output_tokens: 5 };
  call.mockResolvedValueOnce({ data: { individuals: [], relations: [row] }, usage })
      .mockResolvedValueOnce({ data: { relations: [row, good, invented] }, usage });
  const result = await extractABox({ documents: [{ name: "friends", text: quote }], tbox: schema, requireEvidence: true, reviewAssertions: true, reviewRelationPairs },
    { provider: "mock", model: "test" });
  expect(result.abox.individuals.find((i) => i.id === "ana")?.objectProperties?.map((e) => e.targetId)).toEqual(reviewRelationPairs ? ["bea", "cal"] : ["bea"]);
  expect(result.abox.individuals.find((i) => i.id === "cal")?.objectProperties).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(reviewRelationPairs ? 2 : 1);
  if (reviewRelationPairs) expect(call.mock.calls[1][0].toolName).toBe("review_source_relations");
  expect(result.usage).toMatchObject(reviewRelationPairs ? { input_tokens: 20, output_tokens: 10 } : usage);
});

it("restores compact Luna IDs before assembly and proposal review in a normal tree run", async () => {
  const person = "urn:ontology:kind:Person";
  const ns = "https://example.org/relations/";
  const schema = {
    baseIri: ns,
    prefixes: {},
    classes: [{ uri: person, label: "Person" }],
    dataProps: [],
    subClassOf: {},
    objectProps: Array.from({ length: 15 }, (_, i) => ({
      uri: ns + "p" + i, label: "relation " + i, kind: "object" as const, domain: [person], range: [person],
    })),
  };
  const quote = "Ana knows Bea.";
  call.mockResolvedValueOnce({
    data: {
      individuals: [],
      relations: [{
        subject: "Ana", subjectId: "ana", subjectType: "Person",
        object: "Bea", objectId: "bea", objectType: "Person", propUri: "p1", quote,
      }],
      proposedTerms: [{ kind: "class", name: "Mentor", definition: "A mentor", parent: "Person", quote }],
    },
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const result = await extractABox({
    tbox: schema, style: "tree", proposeTerms: true,
    knownIndividuals: { individuals: [{ id: "ana", label: "Ana", classUri: person }] },
    documents: [{ name: "friends", text: quote }],
  }, { provider: "codex-cli", model: "gpt-6-luna" });
  expect(call.mock.calls[0][0].system).toContain("compare the definitions of the applicable properties");
  expect(call.mock.calls[0][0].schema.properties.relations.items.properties.propUri.enum).toContain("p1");
  expect(call.mock.calls[0][0].extra).toContain('ana [Person] "Ana"');
  expect(result.abox.individuals.find((n) => n.id === "ana")).toMatchObject({
    classUri: person, objectProperties: [{ propUri: ns + "p1", targetId: "bea" }],
  });
  expect(result.unmatched[0].parent).toBe(person);
});

it("copies a unique full source line locally and sends only unresolved citations to the repair model", async () => {
  const { repairSourceQuotes } = await import("../research/eval/archived/quoteRepair.ts");
  const quotes = ["The finding holds.", "A repeated line.", "The amount is 2.5.", "A full line with an invented ending."];
  const text = ["The finding holds .", "A repeated line .", "A repeated line .", "The amount is 25 .", "A full line ."].join("\n");
  const nodes = quotes.map((sourceEvidence, i) => ({ id: String(i), classUri: "urn:test:Tool", sourceEvidence }));
  call.mockResolvedValueOnce({ data: { repairs: [] }, usage: { input_tokens: 10, output_tokens: 3 } });
  const result = await repairSourceQuotes({ individuals: nodes }, [{ name: "paper", text }], { provider: "mock", model: "test" });
  expect(result.abox.individuals[0].evidence).toEqual([{ quote: "The finding holds .", status: "unverified" }]);
  expect(call).toHaveBeenCalledTimes(1);
  const refs = JSON.parse(call.mock.calls[0][0].lead.split("\n")[1]);
  expect(refs.map((ref: { previousQuote: string }) => ref.previousQuote)).toEqual(quotes.slice(1));
  expect(result.abox.individuals.slice(1).map((n) => n.sourceEvidence)).toEqual(quotes.slice(1));
  expect(nodes[0].sourceEvidence).toBe(quotes[0]);
});

it("locates evidence for imported triples using the property label and only the asserted links", async () => {
  const { repairSourceQuotes } = await import("../research/eval/archived/quoteRepair.ts");
  const ns = "https://example.test/";
  const source = "Ada worked for Acme.";
  const nodes = [
    { id: "ada", classUri: "", label: "Ada", objectProperties: [{ propUri: ns + "P108", targetId: "acme" }] },
    { id: "acme", classUri: "", label: "Acme" },
  ];
  call.mockResolvedValueOnce({
    data: { repairs: [{ id: "E1", document: 1, located: true, firstLine: 1, lastLine: 1 }] },
    usage: { input_tokens: 10, output_tokens: 3 },
  });
  const result = await repairSourceQuotes({ individuals: nodes }, [{ name: "work", text: source }],
    { provider: "mock", model: "test" }, { propertyLabels: new Map([[ns + "P108", "employer"]]) });
  const refs = JSON.parse(call.mock.calls[0][0].lead.split("\n")[1]);
  expect(refs).toEqual([{ id: "E1", claim: "Ada employer: Acme", previousQuote: "" }]);
  expect(result.abox.individuals[0].objectProperties?.[0].evidence?.[0].quote).toBe(source);
  expect(result.abox.individuals.every(n => !n.evidence)).toBe(true);
});
