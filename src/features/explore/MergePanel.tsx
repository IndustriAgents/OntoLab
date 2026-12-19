// Merge review (B3): the duplicate candidates entity resolution found, each with
// why it thinks so — a shared Wikidata/GeoNames/UMLS identifier, matching
// names, close meaning, or the model's reason. Nothing is merged until a person
// says so; "Merge" moves every claim, its evidence and the incoming links to the
// kept individual, and Undo takes it back.

import { assessChanges } from "../../../shared/domain/knowledge/assessment";
import type { TBoxModel } from "../../../shared/contracts/tbox";
import { useMemo, useState } from "react";
import type { ABoxResult } from "../../../shared/contracts/abox";
import type { MergeCandidate, RevisionContent } from "../../../shared/contracts/project";
import { assessIdentityChanges } from "../../../shared/domain/knowledge/changeSet";
import { displayName } from "../../../shared/ontology/resolution";
import { localName } from "../../../shared/ontology/iri";
import { StatusBadge } from "../../components/ui/ui";

const METHOD: Record<MergeCandidate["method"], string> = {
  grounding: "same external identifier",
  label: "matching names",
  embedding: "similar meaning",
  llm: "model's judgement",
};

interface Props {
  tbox: TBoxModel | null;
  content: RevisionContent;
  onChange: (next: RevisionContent, label: string) => void;
  onSelect: (id: string) => void;
}

export function MergePanel({ tbox, content, onChange, onSelect }: Props) {
  const all = content.resolution?.candidates ?? [];
  const abox: ABoxResult = content.abox ?? { individuals: [] };
  const byId = new Map(abox.individuals.map((i) => [i.id, i]));
  // Candidates whose individuals no longer all exist (merged or deleted since) are stale.
  const [failure, setFailure] = useState("");
  const assessment = useMemo(() => (tbox && content.abox ? assessChanges(content.abox, tbox) : null), [content.abox, tbox]);
  const live = all.filter((c) => c.ids.filter((id) => byId.has(id)).length >= 2);
  const [showDistinct, setShowDistinct] = useState(false);
  const [keep, setKeep] = useState<Record<string, string>>({});
  if (!live.length) return null;
  const reason = (ids: string[]) =>
    assessment ? assessment.mergeConflict(ids.filter((id) => byId.has(id))) : "Waiting for ontology checks.";
  const recommended = live.filter((c) => c.decision === "merge" && !reason(c.ids));
  const shown = live.filter((c) => showDistinct || c.decision !== "distinct");

  const merge = (cands: MergeCandidate[]) => {
    if (!tbox) return;
    const result = assessIdentityChanges(
      abox,
      tbox,
      cands.map((c) => {
        const first = keep[c.id] ?? c.ids[0];
        return { kind: "merge", ids: [first, ...c.ids.filter((id) => id !== first)] };
      }),
    );
    if (result.status === "blocked") {
      setFailure(result.reason);
      return;
    }
    const next = result.abox;
    const done = new Set(cands.map((c) => c.id));
    setFailure("");
    onChange(
      { ...content, abox: next, resolution: { candidates: all.filter((c) => !done.has(c.id)) } },
      cands.length === 1 ? `Merge ${cands[0].label}` : `Merge ${cands.length} duplicates`,
    );
  };
  const keepSeparate = (c: MergeCandidate) => {
    if (!tbox) return;
    const result = assessIdentityChanges(abox, tbox, [{ kind: "separate", ids: c.ids }]);
    if (result.status === "blocked") return;
    onChange(
      {
        ...content,
        abox: result.abox,
        resolution: {
          candidates: all.map((x) =>
            x.id === c.id ? { ...x, decision: "distinct" as const, explanation: `${x.explanation}; kept separate by a reviewer` } : x,
          ),
        },
      },
      `Keep ${c.label} separate`,
    );
  };

  return (
    <section className="merge-panel card" aria-labelledby="merge-h">
      <div className="card-head">
        <h3 id="merge-h">Possible duplicates</h3>
        <span className="file">
          {recommended.length} recommended · {live.length - recommended.length} to check
        </span>
      </div>
      <div className="row-actions">
        {recommended.length > 0 && (
          <button className="btn sm" onClick={() => merge(recommended)}>
            Merge {recommended.length} recommended
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={showDistinct} onChange={(e) => setShowDistinct(e.target.checked)} /> Show pairs judged different
        </label>
      </div>
      {failure && <p role="alert">{failure}</p>}
      <ul className="merge-list">
        {shown.map((c) => {
          const blocked = reason(c.ids);
          const members = c.ids.filter((id) => byId.has(id));
          return (
            <li key={c.id} className={`merge-${c.decision}`}>
              <div className="merge-head">
                <StatusBadge tone={blocked ? "warn" : c.decision === "merge" ? "ok" : c.decision === "distinct" ? "muted" : "info"}>
                  {blocked ? "Keep separate" : c.decision === "merge" ? "recommended" : c.decision === "distinct" ? "different" : "unsure"}
                </StatusBadge>
                <span className="muted">
                  {METHOD[c.method]} · {Math.round(c.score * 100)}%
                </span>
              </div>
              <div className="merge-members" role="radiogroup" aria-label="Individual to keep">
                {members.map((id) => {
                  const ind = byId.get(id)!;
                  return (
                    <label key={id} className="merge-member">
                      <input
                        type="radio"
                        name={`keep-${c.id}`}
                        checked={(keep[c.id] ?? members[0]) === id}
                        onChange={() => setKeep((k) => ({ ...k, [c.id]: id }))}
                      />
                      <button type="button" className="cite" onClick={() => onSelect(id)}>
                        {displayName(ind)}
                      </button>
                      <span className="muted small">
                        {localName(ind.classUri)} · {(ind.dataProperties?.length ?? 0) + (ind.objectProperties?.length ?? 0)} claims
                        {ind.sameAs?.length ? " · grounded" : ""}
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="row-sub">{blocked || c.explanation}</div>
              <div className="row-actions">
                <button className="btn ghost sm" disabled={!!blocked} onClick={() => merge([c])}>
                  Merge into the selected one
                </button>
                {c.decision !== "distinct" && (
                  <button className="btn ghost sm" onClick={() => keepSeparate(c)}>
                    Keep separate
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
