import { afterEach, expect, it, vi } from "vitest";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import { extractRHF } from "../server/modules/extraction/rhf.ts";
import * as structured from "../server/integrations/llm/structured.ts";

const tbox = parseTBox(`
@prefix : <https://factory.example/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:Motor a owl:Class . :Fault a owl:Class .
:showsFault a owl:ObjectProperty ; rdfs:domain :Motor ; rdfs:range :Fault .
:ratedRPM a owl:DatatypeProperty ; rdfs:range <http://www.w3.org/2001/XMLSchema#integer> .
`);
const text = "M1 shows overheating at 3000 RPM.";
const req = { tbox, documents: [{ name: "report", text }] };
const ctx = { provider: "mock" as const, model: "mock-1" };
const reply = (rows: unknown[]) => ({ data: { rows }, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 20 } });
afterEach(() => {
  vi.restoreAllMocks();
});

it("uses custom properties, propagates only source-backed subjects and grounds links and literals", async () => {
  const motor = "C" + tbox.classes.findIndex((c) => c.uri.endsWith("Motor"));
  const fault = "C" + tbox.classes.findIndex((c) => c.uri.endsWith("Fault"));
  const head = { property: "P0", subject: "M1", classKey: motor };
  const link = { head: "H0", value: "overheating", quote: text, objectType: fault };
  const send = vi
    .spyOn(structured, "callStructured")
    .mockResolvedValueOnce(reply(["P0", "P1", "unknown"]))
    .mockResolvedValueOnce(
      reply([
        { subject: "M1", classKey: motor, alternate: "", properties: ["P0", "P1", "P1"] },
        { subject: "missing", alternate: "", classKey: motor, properties: ["P0"] },
      ]),
    )
    .mockResolvedValueOnce(
      reply([
        link,
        link,
        { ...link, value: "smoke" },
        { ...link, head: "H2" },
        { ...link, head: "H1", value: "3000", objectType: tbox.dataProps[0].range[0] },
      ]),
    );
  const out = await extractRHF(req, ctx);
  expect(send.mock.calls.map(([c]) => c.toolName)).toEqual(["rhf_relations", "rhf_subjects", "rhf_facts"]);
  expect(JSON.parse(send.mock.calls[2][0].extra!).heads).toEqual({ H0: head, H1: { ...head, property: "P1" } });
  expect(out.usage).toEqual({ input_tokens: 300, output_tokens: 30, cache_read_input_tokens: 60 });
  const [m, f] = out.abox.individuals;
  expect(f.label).toBe("overheating");
  expect(m.objectProperties).toHaveLength(1);
  expect(m.objectProperties![0]).toMatchObject({
    propUri: tbox.objectProps[0].uri,
    targetId: f.id,
    evidence: [{ quote: text, status: "unverified" }],
  });
  expect(m.dataProperties![0]).toMatchObject({ value: "3000", datatype: tbox.dataProps[0].range[0] });
});
it("recovers a property missed by an empty first stage and grounds a shorter alternate name", async () => {
  const motor = "C" + tbox.classes.findIndex((c) => c.uri.endsWith("Motor"));
  const fault = "C" + tbox.classes.findIndex((c) => c.uri.endsWith("Fault"));
  const send = vi
    .spyOn(structured, "callStructured")
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(reply([{ subject: "Motor M1", alternate: "M1", properties: ["P0"], classKey: motor }]))
    .mockResolvedValueOnce(reply([{ head: "H0", value: "overheating", quote: "S1", objectType: fault }]));
  const out = await extractRHF(req, ctx);
  expect(out.abox.individuals[0]).toMatchObject({ label: "M1", objectProperties: [{ evidence: [{ quote: text }] }] });
  expect(out.notes.join(" ")).toContain("Recovered 1 property selections and 1 alternate names");
  expect(send.mock.calls[1][0].extra).toContain("showsFault");
  expect(send.mock.calls[2][0].extra).not.toContain("ratedRPM");
});
it("rejects ungrounded subjects and incompatible domains before the fact call", async () => {
  const fault = "C" + tbox.classes.findIndex((c) => c.uri.endsWith("Fault"));
  const send = vi
    .spyOn(structured, "callStructured")
    .mockResolvedValueOnce(reply(["P1"]))
    .mockResolvedValueOnce(
      reply([
        { subject: "unknown", alternate: "missing", classKey: fault, properties: ["P1"] },
        { subject: "overheating", alternate: "", classKey: fault, properties: ["P0"] },
      ]),
    );
  const out = await extractRHF(req, ctx);
  expect(out.usage.input_tokens).toBe(200);
  expect(out.abox.individuals).toEqual([]);
  expect(send).toHaveBeenCalledTimes(2);
});
it("keeps completed usage on failure", async () => {
  vi.spyOn(structured, "callStructured")
    .mockResolvedValueOnce(reply(["P1"]))
    .mockRejectedValueOnce(new Error("offline"));
  await expect(extractRHF(req, ctx)).rejects.toMatchObject({ usage: { input_tokens: 100 } });
});
it("uses direct extraction for class-only ontologies", async () => {
  const send = vi.spyOn(structured, "callStructured").mockResolvedValue({ data: { individuals: [] }, usage: reply([]).usage });
  await extractRHF({ ...req, tbox: { ...tbox, objectProps: [], dataProps: [] } }, ctx);
  expect(send.mock.calls[0][0].toolName).toBe("emit_abox");
});

it("keeps titles in the source but removes honorifics from grounded person labels only with corroboration", async () => {
  const person = parseTBox(`
 @prefix : <https://example.org/> .
 @prefix owl: <http://www.w3.org/2002/07/owl#> .
 :Person a owl:Class . :code a owl:DatatypeProperty .
 `);
  const documents = [
    { name: "source", text: "Dr. Jane Morgan holds A1. Morgan confirmed it. Sir Robin Finch holds B2. Alex Finch holds C3." },
  ];
  const subjects = [
    ["Dr. Jane Morgan", "Morgan"],
    ["Sir Robin Finch", "Finch"],
    ["Alex Finch", "Finch"],
  ].map(([subject, alternate]) => ({ subject, alternate, properties: ["P0"], classKey: "C0" }));
  vi.spyOn(structured, "callStructured")
    .mockResolvedValueOnce(reply(["P0"]))
    .mockResolvedValueOnce(reply(subjects))
    .mockResolvedValueOnce(
      reply(["A1", "B2", "C3"].map((value, i) => ({ head: "H" + i, value, quote: documents[0].text, objectType: "string" }))),
    );
  const { abox } = await extractRHF({ tbox: person, documents }, ctx);
  expect(abox.individuals.map((n) => n.label)).toEqual(["Jane Morgan", "Sir Robin Finch", "Alex Finch"]);
  expect(abox.individuals[0].dataProperties![0].evidence![0].quote).toBe(documents[0].text);
});
