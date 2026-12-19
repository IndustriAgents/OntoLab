import console from "node:console";
import process from "node:process";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { extractRHF } from "../../../server/services/rhf.ts";
import { setTimeout as wait } from "node:timers/promises";
import { callStructured } from "../../../server/structured.ts";
import assert from "node:assert/strict";
const [base, out, ...only] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const read = (p) => JSON.parse(fs.readFileSync(base + "/" + p + ".json", "utf8"));
const { tbox, ctx } = read("schema");
const inputs = read("inputs");
const jobs = ["seven", "confirmation"].flatMap((panel) => read(panel).sample.map((id) => ({ panel, id })));
async function worker() {
  while (jobs.length) {
    const { id, panel } = jobs.shift(),
      doc = inputs.find((d) => d.id === id);
    if (only.length && !only.includes(id)) continue;
    const path = out + "/rhf-" + id + ".json";
    if (fs.existsSync(path)) continue;
    // Keep successful stages on disk. Resume only if the entire request is identical.
    async function checkpoint(call) {
      const stagePath = path + "." + call.toolName + ".stage";
      const hash = createHash("sha256").update(JSON.stringify(call)).digest("hex");
      if (fs.existsSync(stagePath)) {
        const saved = JSON.parse(fs.readFileSync(stagePath, "utf8"));
        assert.equal(saved.hash, hash);
        call.onUsage(call, saved.result.usage);
        return saved.result;
      }
      for (let attempt = 0; ; attempt++) {
        await wait(attempt ? 30000 * 2 ** (attempt - 1) : 4000);
        let result;
        try {
          result = await callStructured(call);
        } catch (error) {
          if (attempt >= 3 || error.usage || ![429, 502, 503].includes(error.status)) throw error;
          console.warn(id, call.toolName, "retry after", error.status);
          continue;
        }
        fs.writeFileSync(stagePath, JSON.stringify({ hash, result }), { flag: "wx" });
        return result;
      }
    }
    const calls = [],
      started = Date.now();
    try {
      const result = await extractRHF(
        { tbox, documents: [{ name: doc.title, text: doc.text }] },
        { ...ctx, onUsage: (c, usage) => calls.push({ stage: c.toolName, usage }) },
        checkpoint,
      );
      for (const k of ["input_tokens", "output_tokens"])
        assert.equal(
          calls.reduce((n, r) => n + r.usage[k], 0),
          result.usage[k],
        );
      fs.writeFileSync(
        path,
        JSON.stringify(
          {
            id,
            panel,
            mode: "rhf",
            doc_sha256: createHash("sha256").update(doc.text).digest("hex"),
            started,
            ms: Date.now() - started,
            config: ctx,
            calls,
            result,
          },
          null,
          2,
        ),
        { flag: "wx" },
      );
      console.log(id, calls.length, result.usage, result.notes);
    } catch (e) {
      console.error(id, e, calls);
      process.exitCode = 1;
    }
  }
}
await worker();
