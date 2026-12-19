import fs from "node:fs";
import process from "node:process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { extractRHF } from "../../../server/services/rhf.ts";
const [base, raw, out] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const { tbox, ctx } = read(base + "/schema.json");
const inputs = read(base + "/inputs.json");
fs.mkdirSync(out, { recursive: true });
for (const file of fs.readdirSync(raw).filter((name) => /^rhf-\d+\.json$/.test(name))) {
  const receipt = read(raw + "/" + file);
  const doc = inputs[Number(receipt.id)];
  const calls = [];
  const result = await extractRHF({ tbox, documents: [{ name: doc.title, text: doc.text }] }, ctx, async (call) => {
    const stage = file + "." + call.toolName + ".stage";
    const saved = read(raw + "/" + stage);
    assert.equal(saved.hash, createHash("sha256").update(JSON.stringify(call)).digest("hex"));
    calls.push({ stage: call.toolName, usage: saved.result.usage });
    fs.copyFileSync(raw + "/" + stage, out + "/" + stage);
    return saved.result;
  });
  assert.deepEqual(calls, receipt.calls);
  assert.deepEqual(result.usage, receipt.result.usage);
  fs.writeFileSync(out + "/" + file, JSON.stringify({ ...receipt, result }, null, 2));
}
