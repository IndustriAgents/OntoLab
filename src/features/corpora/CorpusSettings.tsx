import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { api, qk } from "../../lib/projectApi";
import { corpusApi, type CorpusDetail } from "../../lib/corpusApi";
import type { ChunkSettings } from "../../types/research";
import { TokenChunkControls } from "../research/TokenChunkControls";
import { InlineError, StatusBadge } from "../../components/ui/ui";
import type { ProviderId } from "../../lib/api";
import { useModelChoice } from "../../app/providers";
import { ProviderModelSelect } from "../../components/common/ProviderModelSelect";
export function CorpusSettings({ pid, detail, refresh }: { pid: string; detail: CorpusDetail; refresh: () => void }) {
  const location = useLocation();
  const client = useQueryClient();
  const cliModelId = useId();
  const p = detail.corpus,
    meta = p.settings.corpus!,
    choice = useModelChoice();
  const [name, setName] = useState(p.name),
    [ontology, setOntology] = useState(meta.requestedOntologyRevisionId),
    [chunking, setChunking] = useState<ChunkSettings>(
      meta.chunking ?? { method: "section", maxChars: 12000, overlap: 0.12, unit: "tokens" },
    );
  const [pilot, setPilot] = useState(!!meta.decisionEnabled);
  const [cliId, setCliId] = useState(meta.decisionBank?.provider ?? "");
  const [cliModel, setCliModel] = useState(meta.decisionBank?.model ?? "");
  const clis = choice.providers.filter((provider) => provider.kind === "cli" && provider.enabled);
  const cli = clis.find((provider) => provider.id === cliId) ?? clis[0];
  const models = cli?.models.filter((model) => !cli.chatOnlyModels?.includes(model)) ?? [];
  const authorModel = models.includes(cliModel) ? cliModel : (models[0] ?? "");
  const decisionKey = ["corpus-decision", pid] as const;
  const decision = useQuery({ queryKey: decisionKey, queryFn: () => corpusApi.decision(pid) });
  const checkConnection = useMutation({
    mutationFn: () => corpusApi.decision(pid, true),
    onSuccess: (result) => client.setQueryData(decisionKey, result),
  });
  const generate = useMutation({
    mutationFn: (input: { ontologyRevisionId: string; provider: string; model: string }) => corpusApi.generateDecisionBank(pid, input),
  });
  const approved = decision.data?.bank;
  const bank =
    generate.variables?.ontologyRevisionId === ontology && generate.data
      ? generate.data
      : ontology === meta.requestedOntologyRevisionId
        ? approved
        : undefined;
  const connection = decision.data?.connection;
  const versions = useQuery({ queryKey: qk.revisions(meta.parentProjectId), queryFn: () => api.listRevisions(meta.parentProjectId) });
  const [manual, setManual] = useState<{ provider: ProviderId; model: string } | null>(null);
  const nonToken =
    manual ?? (p.settings.provider && p.settings.model ? { provider: p.settings.provider as ProviderId, model: p.settings.model } : choice);
  const target = chunking.unit === "tokens" ? chunking.tokens?.generation : nonToken;
  const available = choice.providers.find((p) => p.enabled && p.id === target?.provider);
  const missing =
    choice.status === "ready" && (!target || !available?.models.includes(target.model) || available.chatOnlyModels?.includes(target.model));
  const save = useMutation({
    mutationFn: () =>
      corpusApi.settings(pid, {
        name,
        ontologyRevisionId: ontology,
        chunking,
        provider: chunking.unit === "tokens" ? chunking.tokens!.generation.provider : nonToken.provider,
        model: chunking.unit === "tokens" ? chunking.tokens!.generation.model : nonToken.model,
        ...(pilot && bank ? { decisionBankId: bank.id } : !pilot && meta.decisionEnabled ? { decisionBankId: null } : {}),
      }),
    onSuccess: () => {
      refresh();
      void client.invalidateQueries({ queryKey: decisionKey });
    },
  });
  const current = detail.graph.content.corpus!.ontology;
  return (
    <div className="corpus-settings">
      <section className="card">
        <h2>Graph identity and ontology</h2>
        <p className="field-hint">The published graph keeps its current ontology until an upgrade is extracted, reviewed and saved.</p>
        <div className="corpus-form">
          <label className="field">
            <span>Graph name</span>
            <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Ontology for the next update</span>
            <select value={ontology} onChange={(e) => setOntology(e.target.value)}>
              {versions.data
                ?.filter((v) => v.status === "committed" && v.stats.modules > 0)
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    Ontology version {v.tboxVersion ?? v.number} · {v.summary}
                  </option>
                ))}
            </select>
          </label>
          <p>
            Current graph uses{" "}
            <Link
              to={`/p/${current.projectId}/ontology?tab=review&rev=${current.revisionId}`}
              state={{ graphReturn: { id: pid, name: p.name, to: location.pathname + location.search } }}
            >
              ontology version {current.number}
            </Link>
            .
          </p>
          {ontology !== current.revisionId && (
            <div className="banner warn">
              The extraction plan will show the sources and graph changes affected by this upgrade. The current graph remains available.
            </div>
          )}
        </div>
      </section>
      <section className="card">
        <h2>Preparation and extraction defaults</h2>
        <p className="field-hint">
          Choose models and separate token budgets before preparing source documents. A change marks affected sources for reprocessing;
          previously published versions remain intact.
        </p>
        <p>
          Saved model · {p.settings.provider} / {p.settings.model}{" "}
          <button type="button" className="btn ghost sm" onClick={choice.reload} disabled={choice.status === "loading"}>
            Refresh models
          </button>
        </p>
        {missing && (
          <p role="alert">
            Model {target?.model} unavailable for extraction. Check your provider sign-in and refresh models, or select a replacement
            explicitly.
          </p>
        )}
        {target && (target.provider !== p.settings.provider || target.model !== p.settings.model) && (
          <p className="banner warn">
            Saving switches extraction to {target.provider} / {target.model}. Review the new plan before processing documents.
          </p>
        )}
        <TokenChunkControls pid={pid} settings={chunking} onChange={setChunking} />
        {chunking.unit !== "tokens" && (
          <ProviderModelSelect
            providers={choice.providers}
            provider={nonToken.provider}
            model={nonToken.model}
            models={available?.models ?? []}
            onProvider={(provider) => {
              const group = choice.providers.find((p) => p.id === provider);
              setManual({ provider, model: group?.models.find((m) => !group.chatOnlyModels?.includes(m)) ?? "" });
            }}
            onModel={(model) => setManual({ provider: nonToken.provider, model })}
            structuredOnly
          />
        )}
        <label className="field">
          <span>Chunk boundaries</span>
          <select value={chunking.method} onChange={(e) => setChunking({ ...chunking, method: e.target.value as ChunkSettings["method"] })}>
            <option value="section">Sections and paragraphs</option>
            <option value="paragraph">Paragraphs</option>
            <option value="fixed">Fixed windows</option>
          </select>
        </label>
      </section>
      <section className="card">
        <h2>Extraction pipeline</h2>
        <div className="corpus-form">
          <div className="row-actions">
            <StatusBadge tone={connection?.available ? "ok" : "muted"}>
              {connection?.available
                ? `Decision model connected · ${connection.model}`
                : decision.isPending
                  ? "Checking decision model…"
                  : "Decision model unavailable"}
            </StatusBadge>
            <button type="button" className="btn ghost" onClick={() => checkConnection.mutate()} disabled={checkConnection.isPending}>
              {checkConnection.isPending ? "Checking…" : "Check decision connection"}
            </button>
          </div>
          {connection?.available && (
            <p className="field-hint">Decision API key {connection.apiKeyConfigured ? "configured on the server" : "not configured"}.</p>
          )}
          {connection && !connection.available && (
            <p className="field-hint">
              Standard extraction is available. Run a local Ollama decision model or set <code>DECISION_BASE_URL</code> and{" "}
              <code>DECISION_MODEL</code> on the OntoLab server. For authenticated endpoints, set <code>DECISION_API_KEY</code>.
            </p>
          )}
          <label className="field">
            <span>Pipeline for the next update</span>
            <select value={pilot ? "decision" : "standard"} onChange={(e) => setPilot(e.target.value === "decision")}>
              <option value="standard">Standard extraction</option>
              <option value="decision" disabled={!connection?.available && !meta.decisionEnabled}>
                Decision model first (pilot)
              </option>
            </select>
          </label>
          {pilot && (
            <>
              <ol>
                <li>Generate and save reusable ontology questions.</li>
                <li>Extract source-backed facts with the decision model.</li>
                <li>Ask the connected CLI to resolve missing or uncertain facts, then review the graph draft.</li>
              </ol>
              <label className="field">
                <span>CLI for question generation and fallback</span>
                <select
                  value={cli?.id ?? ""}
                  onChange={(e) => {
                    setCliId(e.target.value);
                    setCliModel("");
                  }}
                >
                  {!clis.length && <option value="">No CLI available</option>}
                  {clis.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field">
                <label htmlFor={cliModelId}>CLI model</label>
                <select id={cliModelId} value={authorModel} onChange={(e) => setCliModel(e.target.value)}>
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model === "default" ? "Provider default" : model}
                    </option>
                  ))}
                </select>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={!cli || !authorModel || !connection?.available || generate.isPending}
                  onClick={() => cli && generate.mutate({ ontologyRevisionId: ontology, provider: cli.id, model: authorModel })}
                >
                  {generate.isPending ? "Generating questions…" : "Generate question bank"}
                </button>
              </div>
              {bank && (
                <details open={generate.data?.id === bank.id && approved?.id !== bank.id}>
                  <summary>
                    {bank.templates.length} questions · {bank.provider} / {bank.model}
                  </summary>
                  <ul>
                    {bank.templates.map((template) => (
                      <li key={`${template.kind}:${template.uri}`}>
                        <strong>{template.kind === "type" || template.kind === "attribute" ? "Choice" : "Noul"}</strong> {template.question}{" "}
                        <span className="field-hint">{template.criterion}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {bank && bank.id !== approved?.id && (
                <p className="field-hint">Save graph settings to approve this question bank and enable the pilot.</p>
              )}
            </>
          )}
          <InlineError error={decision.error ?? checkConnection.error ?? generate.error} />
        </div>
      </section>
      <section className="card">
        <h2>Review policy</h2>
        <StatusBadge tone="info">Only accepted facts appear in answers and exports</StatusBadge>
        <p className="field-hint">
          New extraction claims are proposed for review. A located quote, an automatic entailment check and a person's decision are shown
          separately. Rejected claims and unresolved relationships remain in history.
        </p>
      </section>
      <div className="row-actions">
        <button
          className="btn"
          disabled={!!missing || choice.status !== "ready" || save.isPending || generate.isPending || !name.trim() || (pilot && !bank)}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save graph settings"}
        </button>
        {save.isSuccess && (
          <span role="status">
            Settings saved. <Link to={`/p/${pid}/graph?tab=updates`}>Review the updated extraction plan</Link>.
          </span>
        )}
      </div>
      <InlineError error={save.error ?? versions.error} />
    </div>
  );
}
