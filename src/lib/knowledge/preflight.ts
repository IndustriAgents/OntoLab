import type { ABoxResult } from "../../../shared/contracts/abox";
import type { TBoxModel } from "../../../shared/contracts/tbox";
import { effectiveAbox } from "../../../shared/ontology/factReview";
import { AxiomSet, addABoxAxioms, addTBoxAxioms, runRL } from "../../../shared/ontology/reasoner";

// Run once per proposed batch, never inside candidate enumeration.
export function introducedConflict(before: ABoxResult, after: ABoxResult, schema: TBoxModel) {
  function inspect(graph: ABoxResult) {
    const set = new AxiomSet();
    addTBoxAxioms(set, schema);
    addABoxAxioms(set, effectiveAbox(graph));
    return runRL({ axioms: set.list }).report;
  }
  const next = inspect(after);
  const capped = next.incomplete.find((s) => s.startsWith("Stopped after"));
  if (capped) return capped;
  if (!next.clashes.length) return;
  const previous = inspect(before);
  const key = (c: (typeof next.clashes)[number]) => JSON.stringify([c.code, c.subjects, c.message]);
  const existing = new Set(previous.clashes.map(key));
  return next.clashes.find((c) => !existing.has(key(c)))?.message;
}
