// Exercise authenticated HTTP reads against the frozen reviewed sample.
// Uses an isolated store and the actual SPARQL engine. No generation.
import assert from "node:assert/strict";
process.env.REVIEWED_SAMPLE = "1";
process.env.MOCK_LLM = "0";
process.env.STORE_MODE = "local";
const { startApp } = await import("../tests/helpers.ts");
const { stopSparqlPool } = await import("../server/modules/answers/sparqlPool.ts");
const app = await startApp();
try {
  const client = app.as("reader");
  const sample = await client.json<{ graphId: string; revisionId: string }>("POST", "/api/projects/sample/reviewed");
  assert(sample.body.graphId && sample.body.revisionId);
  const url = "/api/projects/" + sample.body.graphId + "/revisions/" + sample.body.revisionId;
  const read = async () => {
    const response = await client.json<{ rows: unknown[] }>("POST", url + "/sparql", {
      sparql: "SELECT DISTINCT ?s WHERE { ?s ?p ?o } ORDER BY ?s LIMIT 25",
    });
    assert.equal(response.status, 200);
    assert(response.body.rows.length);
    return response.body.rows;
  };
  const expected = await read();
  for (const concurrency of [1, 4, 8]) {
    const latencies: number[] = [];
    const start = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (let n = 0; n < 8; n++) {
          const before = performance.now();
          assert.deepEqual(await read(), expected);
          latencies.push(performance.now() - before);
        }
      }),
    );
    latencies.sort((a, b) => a - b);
    console.log({
      concurrency,
      requests: latencies.length,
      requestsPerSec: Math.round((1000 * latencies.length) / (performance.now() - start)),
      p95Ms: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
    });
  }
} finally {
  await app.close();
  await stopSparqlPool();
}
