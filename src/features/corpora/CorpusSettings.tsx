import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { api, qk } from "../../lib/projectApi";
import { corpusApi, type CorpusDetail } from "../../lib/corpusApi";
import type { ChunkSettings } from "../../../shared/contracts/research";
import { TokenChunkControls } from "../research/TokenChunkControls";
import { InlineError, StatusBadge } from "../../components/ui/ui";
import type { ProviderId } from "../../lib/api";
import { useModelChoice } from "../../app/providers";
import { ProviderModelSelect } from "../../components/common/ProviderModelSelect";
export function CorpusSettings({ pid, detail, refresh }: { pid: string; detail: CorpusDetail; refresh: () => void }) {
  const location = useLocation();
  const p = detail.corpus,
    meta = p.settings.corpus!,
    choice = useModelChoice();
  const [name, setName] = useState(p.name),
    [ontology, setOntology] = useState(meta.requestedOntologyRevisionId),
    [chunking, setChunking] = useState<ChunkSettings>(
      meta.chunking ?? { method: "section", maxChars: 12000, overlap: 0.12, unit: "tokens" },
    );
  const [engine, setEngine] = useState(meta.engine ?? "direct");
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
        chunking:
          engine === "autore"
            ? { method: chunking.method, maxChars: Math.min(chunking.maxChars, 5000), overlap: chunking.overlap }
            : chunking,
        provider: engine === "autore" ? undefined : chunking.unit === "tokens" ? chunking.tokens!.generation.provider : nonToken.provider,
        model: engine === "autore" ? undefined : chunking.unit === "tokens" ? chunking.tokens!.generation.model : nonToken.model,
        engine,
      }),
    onSuccess: () => {
      refresh();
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
            Your model selects properties, identifies subjects and extracts facts in up to three calls per text passage. Custom properties
            are supported.
          </p>
        )}
        {engine === "autore" ? (
          <p className="field-hint">
            Requires the local AutoRE server, parsed text and supported Re-DocRED properties with explicit domains and ranges. New documents
            use passages of up to 5,000 characters. Check the extraction plan for compatibility.
          </p>
        ) : (
          <>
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
            <TokenChunkControls generationOnly pid={pid} settings={chunking} onChange={setChunking} />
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
          </>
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
        <h2>Review policy</h2>
        <StatusBadge tone="info">Only accepted facts appear in answers and exports</StatusBadge>
        <p className="field-hint">New facts require review. Check each claim against its source before accepting it.</p>
      </section>
      <div className="row-actions">
        <button
          className="btn"
          disabled={(engine !== "autore" && (!!missing || choice.status !== "ready")) || save.isPending || !name.trim()}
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
