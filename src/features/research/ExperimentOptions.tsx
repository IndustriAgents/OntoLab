import type { RunOptions } from "../../../shared/contracts/project";
import "./experiment-options.css";

export function ExperimentOptions({
  kind,
  options,
  onChange,
}: {
  kind: "induction" | "extraction";
  options: Partial<RunOptions>;
  onChange: (o: Partial<RunOptions>) => void;
}) {
  const set = (patch: Partial<RunOptions>) => onChange({ ...options, ...patch });
  return (
    <details className="experiment-options">
      <summary>Advanced settings · research parameters</summary>
      <p className="field-hint">
        These settings are saved with each activity. Change one factor at a time when comparing results; inspect recorded steps in
        Processing details.
      </p>
      {kind === "extraction" ? (
        <div className="form-grid">
          <label className="field">
            <span>Cached extraction results</span>
            <select
              value={options.reuseCache === false ? "fresh" : "reuse"}
              onChange={(e) => set({ reuseCache: e.target.value === "reuse" })}
            >
              <option value="reuse">Reuse when available</option>
              <option value="fresh">Recompute with fresh measurements</option>
            </select>
            <span className="field-hint">Recomputing makes new model calls.</span>
          </label>
          {options.engine !== "autore" && options.engine !== "rhf" && (
            <label className="field">
              <span>Prompt representation</span>
              <select
                value={options.promptStyle ?? ""}
                onChange={(e) => set({ promptStyle: (e.target.value || undefined) as RunOptions["promptStyle"] })}
              >
                <option value="">Server default</option>
                <option value="code">Code-style ontology</option>
                <option value="tree">Tree-style ontology</option>
              </select>
            </label>
          )}
        </div>
      ) : (
        <div className="check-list">
          {(
            [
              ["cqGuided", "Guide induction with purpose and competency questions", true],
              ["inductionAxioms", "Propose logical axioms", true],
              ["repair", "Repair ontology pitfalls and inconsistencies", true],
              ["strictGrounding", "Drop unsupported terms instead of flagging them", false],
            ] as const
          ).map(([key, label, fallback]) => (
            <label className="check" key={key}>
              <input type="checkbox" checked={options[key] ?? fallback} onChange={(e) => set({ [key]: e.target.checked })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
      {kind === "extraction" && <p className="field-hint">All new claims are proposed for review.</p>}
    </details>
  );
}
