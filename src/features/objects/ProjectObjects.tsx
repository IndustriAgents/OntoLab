import { useState } from "react";
import { useAuth } from "../../app/auth";
import { ReuseDocument } from "./ReuseDocument";
import type { SourceItem } from "../../../shared/contracts/projectObjects";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { useProject } from "../../app/project";
import { PageHead, InlineError, LoadingState, fmtDate, StatusBadge } from "../../components/ui/ui";
import { objectActions, objectPage } from "../../lib/projectObjects";
import type { ObjectView, ProjectItem } from "../../../shared/contracts/projectObjects";
import "./objects.css";

function ObjectRow({ item, reuse }: { item: ProjectItem; reuse?: (item: SourceItem) => void }) {
  const actions = objectActions(item);
  return (
    <li className="object-row">
      <div>
        <strong>{item.name}</strong>
        <small>
          {item.kind === "document"
            ? [item.version && "Version " + item.version, item.chunks + (item.chunks === 1 ? " chunk" : " chunks")]
                .filter(Boolean)
                .join(" · ")
            : item.kind === "ontology"
              ? item.classes + " classes"
              : item.entities +
                " entities" +
                (item.candidates === undefined
                  ? ""
                  : " · " + item.candidates + (item.candidates === 1 ? " proposed fact" : " proposed facts"))}{" "}
          · {fmtDate(item.date)}
        </small>
      </div>
      {item.kind === "document" ? (
        <StatusBadge tone={item.status === "failed" ? "alert" : item.status === "ready" ? "ok" : "info"}>
          {{ ready: "Ready", failed: "Failed", preparing: "Preparing", unprepared: "Needs preparation" }[item.status]}
        </StatusBadge>
      ) : (
        <StatusBadge tone={item.stale ? "warn" : "info"}>
          {item.stale
            ? "Older draft"
            : item.kind === "ontology"
              ? "Ontology draft"
              : item.kind === "projectGraph"
                ? "Project graph"
                : "Graph draft"}
        </StatusBadge>
      )}
      <div className="row-actions">
        {reuse && item.kind === "document" && !item.managed && (
          <button className="btn ghost sm" onClick={() => reuse(item)}>
            Add to graph
          </button>
        )}
        {actions.map((a) => (
          <Link className="btn ghost sm" key={a.to} to={a.to}>
            {a.label}
          </Link>
        ))}
      </div>
    </li>
  );
}
export default function ProjectObjects({ view }: { view: ObjectView }) {
  const { pid } = useProject(),
    [params, setParams] = useSearchParams();
  const { config } = useAuth();
  const [selected, select] = useState<SourceItem>();
  const library = view === "library";
  const { data, error, isLoading, refetch } = useQuery(objectPage(pid, view, params));
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (key !== "page") next.delete("page");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === "q" });
  };
  const scope = params.get("scope") ?? "",
    q = params.get("q") ?? "";
  return (
    <div className="page">
      <div className="page-wide object-index">
        {library && selected?.scopeId === pid && (
          <ReuseDocument source={selected} destination={params.get("destination")} close={() => select(undefined)} />
        )}
        <PageHead
          title={library ? "Documents" : "Review"}
          actions={
            <Link className="btn ghost" to={`/p/${pid}/graphs`}>
              Knowledge graphs →
            </Link>
          }
        >
          {library
            ? "Inspect project documents and the current sources of each knowledge graph. Each graph keeps its own source history."
            : "Open a draft to check evidence and make decisions. Saved versions stay available in each workspace."}
        </PageHead>
        <div className="object-filters">
          <label className="field">
            <span>Search {library ? "documents" : "drafts"}</span>
            <input
              type="search"
              maxLength={200}
              value={q}
              placeholder={library ? "File or workspace name" : "Summary or workspace name"}
              onChange={(e) => update("q", e.target.value)}
            />
          </label>
          <label className="field">
            <span>Workspace</span>
            <select value={scope} onChange={(e) => update("scope", e.target.value)}>
              <option value="">All workspaces</option>
              {data?.scopes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id === pid ? "Project" : "Graph"} · {s.name}
                </option>
              ))}
              {scope && !data?.scopes.some((s) => s.id === scope) && <option value={scope}>Selected workspace</option>}
            </select>
          </label>
          <span aria-live="polite" className="muted">
            {data && `${data.total} ${library ? "document" : "draft"}${data.total === 1 ? "" : "s"}`}
          </span>
        </div>
        {isLoading && <LoadingState label="Loading project…" />}
        <InlineError error={error} />
        {!!error && (
          <button className="btn ghost" onClick={() => void refetch()}>
            Retry
          </button>
        )}
        {data?.total === 0 && (
          <div className="card">
            {scope || q ? (
              <>
                <p>No matches in this selection.</p>
                <button className="btn ghost" onClick={() => setParams({})}>
                  Clear filters
                </button>
              </>
            ) : library ? (
              <Link to={`/p/${pid}/workflows/tbox?start=documents&step=sources`}>Add project documents →</Link>
            ) : (
              <p>No open drafts. Saved work is available in Versions.</p>
            )}
          </div>
        )}
        {data?.scopes.map((s) => {
          const items = data.items.filter((i) => i.scopeId === s.id);
          if (!items.length) return null;
          return (
            <section key={s.id} className="card" aria-label={s.name}>
              <div className="card-head">
                <h2>{s.name}</h2>
                {s.requestedOntologyVersion != null && <span className="muted">Next update · Ontology v{s.requestedOntologyVersion}</span>}
                <Link to={s.id === pid ? `/p/${pid}/workflows/tbox?start=documents&step=sources` : `/p/${s.id}/graph?tab=documents`}>
                  {s.id === pid ? "Build & sources" : "Graph documents"} →
                </Link>
              </div>
              <ul>
                {items.map((i) => (
                  <ObjectRow key={i.id} item={i} reuse={config?.features?.documentReuse ? select : undefined} />
                ))}
              </ul>
            </section>
          );
        })}
        {data && data.pages > 1 && (
          <div className="row-actions">
            <button className="btn ghost" disabled={data.page === 1} onClick={() => update("page", String(data.page - 1))}>
              Previous
            </button>{" "}
            Page {data.page} of {data.pages}{" "}
            <button className="btn ghost" disabled={data.page === data.pages} onClick={() => update("page", String(data.page + 1))}>
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
