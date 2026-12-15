import { expect, it } from "vitest";
import { compactRelationSchema } from "../server/services/compactRelationSchema.ts";
import type { TBoxModel } from "../src/types/tbox.ts";

const person = "urn:sample:class:Person";
const parent = "https://example.test/prop/parent";
const schema: TBoxModel = {
  baseIri: "urn:sample:",
  prefixes: {},
  subClassOf: {},
  classes: [{ uri: person, label: "Person", comment: "A human" }],
  dataProps: [],
  objectProps: [{ uri: parent, label: "parent", comment: "Parent of the subject.", domain: [person], range: [person], kind: "object" }],
};
it("uses the same short IDs in the catalogue and tool schema, restoring only ontology-valued fields", () => {
  const compact = compactRelationSchema(schema)!;
  expect(compact.schema.objectProps[0]).toMatchObject({ uri: "parent", domain: ["Person"], range: ["Person"] });
  expect(compact.catalogue).toContain(JSON.stringify(["parent", "parent", ["Person"], ["Person"], "Parent of the subject."]));
  const raw = {
    individuals: [{ id: "Person", classUri: "Person", label: "Person" }],
    relations: [
      { subjectId: "parent", subject: "Person", subjectType: "Person", propUri: "parent", objectType: "Person", quote: "parent" },
    ],
  };
  expect(compact.decode(raw)).toEqual({
    individuals: [{ id: "Person", classUri: person, label: "Person" }],
    relations: [{ subjectId: "parent", subject: "Person", subjectType: person, propUri: parent, objectType: person, quote: "parent" }],
  });
  expect(raw.individuals[0].classUri).toBe("Person");
});
it("retains the original representation for ambiguous, external or constrained terms", () => {
  for (const s of [
    { ...schema, classes: [...schema.classes, { uri: "http://other/Person" }] },
    { ...schema, subClassOf: { [person]: ["urn:other"] } },
    { ...schema, objectProps: [{ ...schema.objectProps[0], range: ["urn:other"] }] },
    { ...schema, objectProps: [{ ...schema.objectProps[0], functional: true }] },
  ])
    expect(compactRelationSchema(s)).toBeUndefined();
});
