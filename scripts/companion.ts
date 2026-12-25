import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import Ajv from "ajv";
import type { ABoxResult } from "../shared/contracts/abox";
import { parseTBox } from "../shared/ontology/tboxParser";
import { validateABox } from "../shared/ontology/aboxValidator";

const [source, directory] = process.argv.slice(2);
assert(directory && (source === "ai" || source === "data"), "Usage: npm run companion -- <ai|data> <checkout>");
const root = realpathSync(directory);
function read(file: string) {
  const path = join(root, file);
  assert.equal(realpathSync(path), path, "Expected regular companion files without symlinks");
  return readFileSync(path, "utf8");
}

const ai = source === "ai";
const examples = ai ? "modules/question-bank/examples" : "datasets/question-bank";
const schemas = ai ? "modules/question-bank/schemas" : "schemas";
const ajv = new Ajv({ strict: false });
function record<T>(name: string): T {
  const validate = ajv.compile<T>(JSON.parse(read(`${schemas}/${name}.schema.json`)));
  const value: unknown = JSON.parse(read(`${examples}/${name}.json`));
  assert(validate(value), ajv.errorsText(validate.errors));
  return value;
}

const model = parseTBox(read(ai ? `${examples}/motor.ttl` : "ontologies/industrial/motor.ttl"));
const bank = record<{ version: string; plans: { iri: string; domain: string; range: string }[] }>("bank");
const task = record<{ taskId: string; property: string; subject: string; expectedRange: string; evidence: { id: string; text: string }[] }>(
  "escalation",
);
const answer = record<{ taskId: string; status: string; values: { raw: string; sentenceId: string; quote: string }[] }>("answer");
assert.equal(bank.version, "1.0");
assert.equal(new Set(bank.plans.map((p) => p.iri)).size, bank.plans.length);
for (const plan of bank.plans) {
  const prop = [...model.objectProps, ...model.dataProps].find((p) => p.uri === plan.iri);
  assert(prop?.domain.includes(plan.domain) && prop.range.includes(plan.range), "Plan does not match ontology");
}
const plan = bank.plans.find((p) => p.iri === task.property);
assert(plan && plan.range === task.expectedRange && model.objectProps.some((p) => p.uri === plan.iri), "Expected an object property task");
assert.equal(task.taskId, answer.taskId);
assert(answer.status === "supported" && answer.values.length > 0, "Expected a supported example");
const review = { status: "candidate", by: "auto" } as const;
const targets = answer.values.map(({ raw, sentenceId, quote }, index) => {
  const sentence = task.evidence.find((s) => s.id === sentenceId);
  assert(sentence && sentence.text.includes(quote) && quote.includes(raw), "Evidence mismatch");
  const evidence = [{ chunkId: sentenceId, quote, status: "verified" as const }];
  return { id: `value-${index}`, classUri: plan.range, label: raw, evidence, review };
});
const abox: ABoxResult = {
  individuals: [
    {
      id: "subject",
      classUri: plan.domain,
      label: task.subject,
      review,
      objectProperties: targets.map(({ id, evidence }) => ({ propUri: plan.iri, targetId: id, evidence, review })),
    },
    ...targets,
  ],
};
assert.deepEqual(validateABox(abox, model), []);
console.log(JSON.stringify(abox, null, 2));
