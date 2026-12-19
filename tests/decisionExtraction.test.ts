import {
  DECISION_POLICY,
  decisionPassageStart,
  decisionPassages,
  extractDecisionPassage,
  isStructuralNumber,
} from "../research/eval/archived/decisions/extraction.ts";
import { decideInBatches, decisionConnection, type Question } from "../server/decisions/client.ts";
import { coverageCandidates } from "../research/eval/archived/decisions/coverage.ts";
import { joinAdjacentCoverage, type DecisionFallbackScope } from "../research/eval/archived/decisions/fallback.ts";
import { parseTBox } from "../shared/ontology/tboxParser.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import type { DecisionBank } from "../shared/contracts/decision.ts";

const ns = "http://example.org/pilot#";
const ttl = `
@prefix ex: <${ns}>.
@prefix owl: <http://www.w3.org/2002/07/owl#>.
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
ex:Sample a owl:Class.
ex:Quenching a owl:Class.
ex:underwent a owl:ObjectProperty; rdfs:domain ex:Sample; rdfs:range ex:Quenching.
ex:temperatureC a owl:DatatypeProperty; rdfs:domain ex:Quenching; rdfs:range xsd:decimal.
ex:identifier a owl:DatatypeProperty; rdfs:domain ex:Sample; rdfs:range xsd:string.
`;
const templates: DecisionBank["templates"] = [
  { kind: "type", uri: ns + "Sample", question: "Is {mention} an identified sample?", criterion: "An explicitly identified sample." },
  { kind: "type", uri: ns + "Quenching", question: "Is {mention} a performed quenching event?", criterion: "A performed quenching event." },
  {
    kind: "relationship",
    uri: ns + "underwent",
    question: "Did {subject} undergo {object}?",
    criterion: "The sample underwent the stated treatment.",
  },
  {
    kind: "attribute",
    uri: ns + "temperatureC",
    question: "Which Celsius value is assigned to {subject}?",
    criterion: "The Celsius value of this event.",
  },
  {
    kind: "attribute",
    uri: ns + "identifier",
    question: "Which identifier is assigned to {subject}?",
    criterion: "The identifier of this sample.",
  },
  {
    kind: "coverage",
    uri: "",
    question: "Is there a supported fact with a missing candidate?",
    criterion: "There is a missing mention or value in a supported fact.",
  },
];

it("assigns identical overlap to the earlier chunk and preserves a statement that straddles the boundary", () => {
  const overlap = "The sample uses a pump.\n\n";
  const prefix = "A guide.\n\n";
  const previous = { start: 0, text: prefix + overlap };
  const same = { start: prefix.length, text: overlap + "Close the cover." };
  expect(decisionPassages(same.text, decisionPassageStart(previous, same))).toEqual([{ start: overlap.length, end: same.text.length }]);
  const interrupted = { ...previous, text: previous.text + "Set the flow to " };
  const continued = { start: same.start, text: overlap + "Set the flow to 3 litres per minute." };
  expect(decisionPassageStart(interrupted, continued)).toBe(overlap.length);
  expect(
    decisionPassageStart(
      { ...previous, text: previous.text + "Set the flow to 3." },
      { start: same.start, text: overlap + "Set the flow to 3.5 litres per minute." },
    ),
  ).toBe(overlap.length);
  expect(decisionPassageStart(previous, { ...same, text: same.text.replace("pump", "valve") })).toBe(0);
  expect(decisionPassageStart(undefined, same)).toBe(0);
});

it("joins adjacent coverage gaps while retaining the limits of separate or targeted passages", () => {
  const chunk = { id: "c1", documentId: "d1", projectId: "p1", ordinal: 0, start: 0, end: 15, text: "One. Two. Both." };
  const first: DecisionFallbackScope = {
    id: "first",
    chunk,
    bounds: { start: 0, end: 5 },
    gaps: [{ kind: "coverage", reason: "possible missing candidate" }],
  };
  const second: DecisionFallbackScope = {
    ...first,
    id: "second",
    bounds: { start: 5, end: 10 },
    gaps: [...first.gaps, { kind: "type", reason: "uncertain", mention: "Two", classes: [ns + "Sample"] }],
  };
  const targeted: DecisionFallbackScope = { ...second, id: "third", bounds: { start: 10, end: 15 }, gaps: second.gaps.slice(1) };
  expect(joinAdjacentCoverage([first, second, targeted])).toEqual([
    { ...first, bounds: { start: 0, end: 10 }, gaps: second.gaps },
    targeted,
  ]);
  expect(joinAdjacentCoverage([first, { ...second, bounds: { start: 6, end: 10 } }])).toHaveLength(2);
  expect(joinAdjacentCoverage([first, { ...second, chunk: { ...chunk, id: "c2" } }])).toHaveLength(2);
  expect(first.bounds.end).toBe(5);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("filters enumerators while preserving numeric data in a table", () => {
  const table = "No. | Part | Description\n6 | Port | rated for 6 V\n7 | Bridge | rated for 3 Mbps";
  expect(isStructuralNumber(table, table.indexOf("6 |"), table.indexOf("6 |") + 1)).toBe(true);
  expect(isStructuralNumber(table, table.indexOf("6 V"), table.indexOf("6 V") + 1)).toBe(false);
  expect(isStructuralNumber("Temperature | Part | Comment\n6 | Port | cooled\n7 | Bridge | warmed", 29, 30)).toBe(false);
  expect(isStructuralNumber("2. Fit the connector", 0, 1)).toBe(true);
  expect(isStructuralNumber("6.2 V at the outlet", 0, 3)).toBe(false);
});

it("does not ask for the reverse of a directed link already supported by the same excerpt", () => {
  const source = "Sample S1 passes workpieces to Sample S2.";
  const propUri = ns + "feedsInto";
  const tbox = parseTBox(
    ttl +
      `
    ex:feedsInto a owl:ObjectProperty; rdfs:label "feeds into"; rdfs:domain ex:Sample; rdfs:range ex:Sample;
      rdfs:comment "The first sample passes workpieces to the second sample." .
  `,
  );
  const chunk = { id: "c", documentId: "d", projectId: "p", ordinal: 0, start: 0, end: source.length, text: source };
  const S1 = { id: "s1", label: "Sample S1", classUri: ns + "Sample" };
  const S2 = { id: "s2", label: "Sample S2", classUri: ns + "Sample" };
  expect(coverageCandidates(tbox, [chunk], { individuals: [S1, S2] }).some(({ gap }) => gap.property === propUri)).toBe(true);
  const known = {
    ...S1,
    objectProperties: [
      {
        propUri,
        targetId: S2.id,
        evidence: [{ quote: source, status: "verified" as const, documentId: "d", start: 0, end: source.length }],
      },
    ],
  };
  expect(coverageCandidates(tbox, [chunk], { individuals: [known, S2] }).some(({ gap }) => gap.property === propUri)).toBe(false);
});

it("splits capacity-rejected decision requests and retains the answers that fit", async () => {
  const calls: string[][] = [];
  const server = createServer(async (req, res) => {
    const data: Buffer[] = [];
    for await (const chunk of req) data.push(chunk as Buffer);
    const { questions } = JSON.parse(Buffer.concat(data).toString()) as { questions: Record<string, Question> };
    const ids = Object.keys(questions);
    calls.push(ids);
    res.setHeader("content-type", "application/json");
    if (ids.length > 1 || ids[0] === "blocked") {
      res.writeHead(500).end(JSON.stringify({ error: "Context size has been exceeded." }));
      return;
    }
    res.end(
      JSON.stringify({
        model: "test-nimble",
        answers: Object.fromEntries(ids.map((id) => [id, { type: "noul", noul: 0.95 }])),
        usage: { input_tokens: 21, output_tokens: 2 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("DECISION_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("DECISION_MODEL", "test-nimble");
  try {
    const connection = await decisionConnection(true);
    expect(connection.available).toBe(true);
    const q: Question = { type: "noul", instructions: "Is there a claim?", criteria: { false: "No", true: "Yes" } };
    const result = await decideInBatches(
      {
        bank: { id: "", ontologyHash: "", provider: "codex-cli", model: "default" },
        model: connection.model,
        connectionId: connection.connectionId!,
        policy: DECISION_POLICY,
        fallbackLimit: 20,
      },
      "A sample is present.",
      { retained: q, blocked: q },
      AbortSignal.timeout(3000),
    );
    expect(calls.slice(1)).toEqual([["retained", "blocked"], ["retained"], ["blocked"]]);
    expect(result.answers).toEqual({ retained: { type: "noul", noul: 0.95 } });
    expect(result.trace[1]).toMatchObject({ inputTokens: 21, outputTokens: 2 });
    expect(result.trace[2].error).toMatch(/input capacity/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("keeps numbered descriptions open for review and assigns repeated labels to their own row", async () => {
  const text = "No. | Part | Description\n6 | Sample S9 | A brass prototype.";
  vi.stubEnv("DECISION_BASE_URL", "http://127.0.0.1:48909");
  vi.stubEnv("DECISION_MODEL", "test-table");
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as { questions: Record<string, Question> };
    const ids = Object.keys(request.questions);
    asked.push(...ids);
    return Response.json({
      model: "test-table",
      answers: Object.fromEntries(ids.map((id) => [id, { type: "noul", noul: id === "coverage" ? 0.01 : 0.99 }])),
    });
  });
  const connection = await decisionConnection(true);
  const bank = { id: "", ontologyHash: "", provider: "codex-cli", model: "default", templates };
  const input: Parameters<typeof extractDecisionPassage>[0] = {
    config: { bank, model: connection.model, connectionId: connection.connectionId!, policy: DECISION_POLICY, fallbackLimit: 20 },
    bank,
    tbox: parseTBox(ttl),
    chunk: { id: "c", documentId: "d", projectId: "p", start: 0, end: text.length, ordinal: 0, text },
    bounds: { start: 0, end: text.length },
    known: { individuals: [] },
  };
  const result = await extractDecisionPassage(input);
  expect(result.abox.individuals).toEqual([expect.objectContaining({ label: "S9", classUri: ns + "Sample" })]);
  expect(result.gaps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "attribute", property: ns + "identifier", reason: "unassessed literal in a table description" }),
      { kind: "coverage", reason: "table description could contain other unassessed facts" },
    ]),
  );
  expect(asked.some((id) => id.startsWith("fact_"))).toBe(false);

  const repeated = "No. | Stage | Description\n1 | Quenching | First quenching.\n2 | Quenching | Second quenching.";
  const rows = await extractDecisionPassage({
    ...input,
    chunk: { ...input.chunk, text: repeated, end: repeated.length },
    bounds: { start: 0, end: repeated.length },
  });
  expect(rows.abox.individuals).toEqual([
    expect.objectContaining({ label: "Quenching", classUri: ns + "Quenching" }),
    expect.objectContaining({ label: "Quenching", classUri: ns + "Quenching" }),
  ]);
  expect(new Set(rows.abox.individuals.map(({ id }) => id)).size).toBe(2);
});
