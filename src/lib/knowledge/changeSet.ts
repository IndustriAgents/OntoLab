import { introducedConflict } from "./preflight";
import type { ABoxResult } from "../../../shared/contracts/abox";
import type { TBoxModel } from "../../../shared/contracts/tbox";
import { applyMerge } from "../../../shared/ontology/resolution";
import { assessChanges, keepSeparate } from "./assessment";

/** Transient identity operations on a single draft snapshot. The first id
 * survives a merge. "distinct" is the existing explicit OWL assertion. */
export type IdentityOperation = { kind: "merge" | "separate" | "distinct"; ids: string[] };
export type ChangeAssessment = { status: "blocked"; reason: string } | { status: "ready"; abox: ABoxResult; merged: number };

// Recheck after each mutation: two individually safe operations can conflict
// together. A failed batch has no partial result to accidentally persist.
export function assessIdentityChanges(base: ABoxResult, schema: TBoxModel, operations: IdentityOperation[]): ChangeAssessment {
  let current = base;
  let merged = 0;
  const live = new Set(base.individuals.map((i) => i.id));
  for (const op of operations) {
    const ids = [...new Set(op.ids.filter((id) => live.has(id)))];
    if (ids.length < 2) continue;
    if (op.kind === "separate") {
      current = keepSeparate(current, ids);
    } else if (op.kind === "distinct") {
      const group = new Set(ids);
      current = {
        ...current,
        individuals: current.individuals.map((i) =>
          group.has(i.id) ? { ...i, differentFrom: [...new Set([...(i.differentFrom ?? []), ...ids.filter((x) => x !== i.id)])] } : i,
        ),
      };
    } else {
      const reason = assessChanges(current, schema).mergeConflict(ids);
      if (reason) return { status: "blocked", reason };
      current = applyMerge(current, ids).abox;
      for (const id of ids.slice(1)) live.delete(id);
      merged++;
    }
  }
  if (current !== base && operations.some((op) => op.kind !== "separate")) {
    const reason = introducedConflict(base, current, schema);
    if (reason) return { status: "blocked", reason };
  }
  return { status: "ready", abox: current, merged };
}
