import { graphPageSize, type GraphResult, type GraphCard } from "../../../shared/contracts/projectObjects";
import { useAuth } from "../../app/auth";
import { api, qk } from "../../lib/projectApi";
import { graphResultHref, graphReviewHref } from "../../../shared/domain/runNavigation";
import { ConnectGraphDialog } from "../connections/ConnectGraphDialog";
import { actionRequestId, runAction } from "../../lib/actionsApi";
import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useProject } from "../../app/project";
import { useModelChoice, selectProps } from "../../app/providers";
import { corpusApi, corpusKeys } from "../../lib/corpusApi";
import { InlineError, LoadingState, Modal, PageHead, StatusBadge } from "../../components/ui/ui";
import { ProviderModelSelect } from "../../components/common/ProviderModelSelect";
import "./corpora.css";
function ResultRow({ revision, older, children }: { revision: GraphResult; older?: boolean; children: React.ReactNode }) {
  const count = revision.stats.individuals;
  const draft = revision.status === "draft";
  return (
    <div className="graph-result-row">
      <div>
        <div className="graph-result-meta">
          <StatusBadge tone={draft ? "warn" : "muted"}>
            {draft ? (older ? "Older draft" : "Draft") : revision.number ? `Version ${revision.number}` : revision.status}
          </StatusBadge>
          <strong>
            {count} {count === 1 ? "entity" : "entities"}
          </strong>
        </div>
        <p>{revision.summary}</p>
      </div>
      <div className="graph-result-actions">{children}</div>
    </div>
  );
}

function LegacyResults({ id, current }: { id: string; current: string | null }) {
  const revisions = useQuery({ queryKey: qk.revisions(id), queryFn: () => api.listRevisions(id) });
  if (revisions.error) return <InlineError error={revisions.error} />;
  return <GraphResults id={id} current={current} results={revisions.data ?? []} />;
}
function GraphResults({ id, current, results }: GraphCard) {
  const saved = results.find((r) => r.id === current);
  return (
    <>
      {saved && !!saved.number && (
        <ResultRow revision={saved}>
          <Link className="btn ghost sm" to={graphResultHref(id, saved.id)}>
            Explore version {saved.number}
          </Link>
        </ResultRow>
      )}
      {results
        .filter((r) => r.status === "draft")
        .map((r) => (
          <ResultRow key={r.id} revision={r} older={r.parentId !== current}>
            <Link className="btn ghost sm" to={graphResultHref(id, r.id)}>
              Explore draft
            </Link>
            <Link className="btn ghost sm" to={graphReviewHref(id, r.id)}>
              Review changes
            </Link>
          </ResultRow>
        ))}
    </>
  );
}
export default function CorporaPage() {
  const { pid, project, revisions } = useProject(),
    navigate = useNavigate(),
    qc = useQueryClient(),
    choice = useModelChoice();
  const [engine, setEngine] = useState<"direct" | "autore" | "rhf">("direct");
  const [connecting, setConnecting] = useState(false);
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(params.has("ontology") || params.has("new")),
    [name, setName] = useState("");
  const [ontology, setOntology] = useState(params.get("ontology") ?? project?.currentRevisionId ?? "");
  const corpora = useQuery({ queryKey: corpusKeys.list(pid), queryFn: () => corpusApi.list(pid) });
  const search = params.get("q") ?? "";
  const query = search.trim().toLowerCase();
  const workspaces = corpora.data?.filter((c) => !c.archived && c.name.toLowerCase().includes(query)) ?? [];
  const { config } = useAuth();
  const requested = Number(params.get("page"));
  const offset = Number.isSafeInteger(requested) && requested > 0 ? requested - 1 : 0;
  const showPage = (index: number, term?: string) => {
    const next = new URLSearchParams(params);
    if (index) next.set("page", String(index + 1));
    else next.delete("page");
    if (term !== undefined) {
      if (term) next.set("q", term);
      else next.delete("q");
    }
    setParams(next, { replace: term !== undefined });
  };
  const pages = Math.ceil(workspaces.length / graphPageSize);
  const page = Math.min(offset, Math.max(0, pages - 1));
  const visible = workspaces.slice(page * graphPageSize, (page + 1) * graphPageSize);
  const ids = visible.filter((g) => g.settings.corpus).map((g) => g.id);
  const batch = !!config?.features?.objectNavigation;
  const cards = useQuery({
    queryKey: ["graph-results", pid, ...ids],
    queryFn: ({ signal }) => corpusApi.graphResults(pid, ids, signal),
    enabled: batch && ids.length > 0,
    retry: false,
    refetchOnMount: "always",
  });
  const byGraph = new Map(cards.data?.map((card) => [card.id, card]));
  const results = revisions.filter(
    (r) => (r.stats.individuals > 0 || r.source === "extraction") && (r.summary + " project graph").toLowerCase().includes(query),
  );
  const versions = revisions.filter((r) => r.status === "committed" && r.stats.modules > 0);
  const selected = versions.some((r) => r.id === ontology) ? ontology : params.has("ontology") ? "" : (versions[0]?.id ?? "");
  const compatible = corpora.data?.filter((g) => !g.archived && g.settings.corpus?.requestedOntologyRevisionId === selected) ?? [];
  const pendingCreation = useRef<{ key: string; requestId: string } | null>(null);
  const create = useMutation({
    retry: false,
    mutationFn: async () => {
      const input = {
        projectId: pid,
        name: name.trim(),
        ontologyRevisionId: selected,
        engine,
        ...(engine !== "autore" ? { provider: choice.provider, model: choice.model } : {}),
      };
      const key = JSON.stringify(input);
      if (pendingCreation.current?.key !== key) pendingCreation.current = { key, requestId: actionRequestId() };
      const response = await runAction("create_knowledge_graph", { ...input, requestId: pendingCreation.current.requestId });
      if (!response.destination) throw new Error("Check the graph list before retrying.");
      return response.destination;
    },
    onSuccess: (destination) => {
      void qc.invalidateQueries({ queryKey: corpusKeys.list(pid) });
      navigate(destination);
    },
  });
  const close = () => {
    setCreating(false);
    setParams(
      (p) => {
        p.delete("ontology");
        p.delete("new");
        return p;
      },
      { replace: true },
    );
  };
  return (
    <div className="page corpus-page">
      <div className="page-wide">
        <PageHead
          title="Knowledge graphs"
          actions={
            <>
              <button className="btn ghost" onClick={() => setConnecting(true)}>
                Connect existing graph
              </button>
              <button className="btn" disabled={!versions.length} onClick={() => setCreating(true)}>
                New knowledge graph
              </button>
            </>
          }
        >
          Turn document collections into reviewed knowledge graphs using a saved ontology.
        </PageHead>
        <div className="corpus-intro">
          <div>
            <strong>Choose a knowledge graph</strong>
            <p>Each workspace keeps its documents, extraction updates and saved graph versions together.</p>
            <span>Documents → Extract → Review & validate → Save graph version</span>
          </div>
          <div>
            <strong>Use a saved ontology</strong>
            <p>Several knowledge graphs can use the same ontology version. Ontology-building documents stay in Build & sources.</p>
            <Link to={`/p/${pid}/workflows/tbox`}>Build & sources →</Link>
          </div>
        </div>
        {!versions.length && (
          <div className="banner warn">
            Save an ontology version before extracting knowledge from documents. Connected graphs can be used immediately.{" "}
            <Link to={`/p/${pid}/ontology`}>Open ontology</Link>
          </div>
        )}
        <label className="field graph-library-search">
          <span>Search knowledge graphs</span>
          <input value={search} maxLength={200} onChange={(e) => showPage(0, e.target.value)} placeholder="Search by name…" />
        </label>
        <InlineError error={corpora.error} />
        {corpora.error && (
          <button className="btn ghost" onClick={() => void corpora.refetch()}>
            Retry
          </button>
        )}
        {corpora.data && query && !workspaces.length && !results.length && <p className="muted">No matching knowledge graphs.</p>}
        {pages > 1 && (
          <nav className="row-actions" aria-label="Graph pages">
            <button className="btn ghost sm" disabled={!page} onClick={() => showPage(page - 1)}>
              Previous
            </button>
            <span aria-live="polite">
              Page {page + 1} of {pages}
            </span>
            <button className="btn ghost sm" disabled={page + 1 === pages} onClick={() => showPage(page + 1)}>
              Next
            </button>
          </nav>
        )}
        {corpora.isLoading ? (
          <LoadingState label="Loading knowledge graphs…" />
        ) : (
          <div className="corpus-cards">
            {visible.map((c) => {
              const card = byGraph.get(c.id);
              return (
                <article className="corpus-card" key={c.id}>
                  <header className="graph-card-heading">
                    <div>
                      <h2>
                        <Link to={`/p/${c.id}/graph`}>{c.name}</Link>
                      </h2>
                      <p>
                        {c.settings.externalGraph
                          ? "Connected graph · live data · read only"
                          : `${c.settings.corpus!.members.filter((m) => !m.removed).length} documents`}
                      </p>
                    </div>
                    <Link className="btn ghost sm" to={`/p/${c.id}/graph`}>
                      Open graph workspace →
                    </Link>
                  </header>
                  {c.settings.corpus &&
                    (!batch || cards.isError ? (
                      <LegacyResults id={c.id} current={c.currentRevisionId} />
                    ) : card ? (
                      <GraphResults {...card} />
                    ) : (
                      <p role="status">Loading versions…</p>
                    ))}
                </article>
              );
            })}
            {!corpora.error && !query && !corpora.data?.length && (
              <div className="corpus-empty">
                <h2>Create your first knowledge graph</h2>
                <p>Add documents for knowledge extraction. Ontology-building documents are never included automatically.</p>
                <button className="btn" disabled={!versions.length} onClick={() => setCreating(true)}>
                  New knowledge graph
                </button>
              </div>
            )}
          </div>
        )}
        {results.length > 0 && (
          <section className="corpus-card project-graph-results">
            <header className="graph-card-heading">
              <div>
                <h2>Project graph results</h2>
                <p>These graphs belong directly to the ontology project and have no separate workspace.</p>
              </div>
            </header>
            {results.map((r) => (
              <ResultRow key={r.id} revision={r}>
                <Link className="btn ghost sm" to={graphResultHref(pid, r.id)}>
                  Open project graph
                </Link>
              </ResultRow>
            ))}
          </section>
        )}
        {connecting && <ConnectGraphDialog pid={pid} onClose={() => setConnecting(false)} />}
        {creating && (
          <Modal
            title={params.has("ontology") ? "Choose extraction destination" : "New knowledge graph"}
            onClose={close}
            footer={
              <>
                <button className="btn ghost" onClick={close}>
                  Cancel
                </button>
                <button
                  className="btn"
                  disabled={
                    !name.trim() ||
                    !selected ||
                    (engine !== "autore" &&
                      (!choice.providerEnabled || !choice.model || choice.selected?.chatOnlyModels?.includes(choice.model))) ||
                    create.isPending
                  }
                  onClick={() => create.mutate()}
                >
                  {create.isPending ? "Creating…" : "Create knowledge graph"}
                </button>
              </>
            }
          >
            <div className="corpus-form">
              {params.has("ontology") && (
                <>
                  <strong>Use an existing graph</strong>
                  {compatible.map((g) => (
                    <Link key={g.id} to={`/p/${g.id}/graph?tab=documents`}>
                      {g.name} · Open documents →
                    </Link>
                  ))}
                  {!compatible.length && <span>No graph configured for this ontology version.</span>}
                  <span className="muted">Other versions require an explicit upgrade in Graph settings.</span>
                  <strong>Create a new graph</strong>
                </>
              )}
              <label className="field">
                <span>Graph name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Housing research" maxLength={200} />
              </label>
              <label className="field">
                <span>Use ontology</span>
                <select value={selected} onChange={(e) => setOntology(e.target.value)}>
                  {!selected && (
                    <option value="" disabled>
                      Choose a saved ontology version
                    </option>
                  )}
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      Ontology version {v.tboxVersion ?? v.number} · {v.summary}
                    </option>
                  ))}
                </select>
              </label>
              <StatusBadge tone="info">Pinned until you choose to upgrade</StatusBadge>
              <label className="field">
                <span>Extraction engine</span>
                <select
                  value={engine}
                  onChange={(e) => setEngine(e.target.value === "autore" ? "autore" : e.target.value === "rhf" ? "rhf" : "direct")}
                >
                  <option value="direct">Direct LLM</option>
                  <option value="rhf">Three-step LLM</option>
                  <option value="autore">AutoRE</option>
                </select>
              </label>
              {engine === "rhf" && (
                <p className="field-hint">
                  Your model selects properties, identifies subjects and extracts facts in up to three calls per text passage. Custom
                  properties are supported.
                </p>
              )}
              {engine === "autore" ? (
                <p className="field-hint">
                  Requires a local AutoRE server and compatible Re-DocRED properties. Check compatibility in the extraction plan.
                </p>
              ) : (
                <details className="method-details" open={!choice.providerEnabled}>
                  <summary>
                    Processing settings · {choice.provider} / {choice.model}
                  </summary>
                  <div className="method-details-body">
                    <ProviderModelSelect {...selectProps(choice)} structuredOnly />
                    <p>Project defaults are selected automatically. Models and document preparation can be changed in Settings.</p>
                  </div>
                </details>
              )}
              {!name.trim() && <p className="field-hint">Enter a graph name to continue.</p>}
              {!selected && (
                <p className="field-hint">
                  Save an ontology version first. <Link to={`/p/${pid}/ontology/overview`}>Open ontology →</Link>
                </p>
              )}
              {engine !== "autore" && !choice.providerEnabled && (
                <p className="field-hint">
                  Choose an enabled model. <Link to="/settings#providers">Open model connections →</Link>
                </p>
              )}
              <p>Your graph workspace starts empty. Add documents, extract and review facts, then save your first graph version.</p>
              <InlineError error={create.error} />
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}
