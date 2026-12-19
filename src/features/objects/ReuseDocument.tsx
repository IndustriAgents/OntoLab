import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { corpusApi, corpusKeys } from "../../lib/corpusApi";
import { qk } from "../../lib/projectApi";
import type { SourceItem } from "../../../shared/contracts/projectObjects";
import { Modal, InlineError, LoadingState } from "../../components/ui/ui";

export function ReuseDocument({ source, destination, close }: { source: SourceItem; destination: string | null; close: () => void }) {
  const pid = source.scopeId;
  const [choice, setChoice] = useState(destination ?? "");
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: ["reuse", pid, source.id],
    queryFn: () => corpusApi.previewReuse(pid, source.id),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const targets = preview.data?.targets ?? [];
  const target = targets.find((t) => t.id === choice) ?? (!choice && targets.length === 1 ? targets[0] : undefined);
  const add = useMutation({
    mutationFn: ({ id, checksum }: { id: string; checksum: string }) => corpusApi.fromProject(id, source.id, checksum),
    onSuccess: (_, { id }) => {
      for (const queryKey of [
        ["objects", pid],
        corpusKeys.list(pid),
        corpusKeys.detail(id),
        corpusKeys.plan(id),
        qk.documents(id),
        qk.project(id),
      ])
        void qc.invalidateQueries({ queryKey });
    },
  });
  const message = add.data
    ? (add.data.message ?? "Document added. The graph will prepare it independently.")
    : target?.state &&
      {
        current: `Already included as version ${target.version}.`,
        historical: `Retained as version ${target.version}. The newer version will stay active.`,
        removed: "This source was removed. Restore it in Graph documents to use it again.",
      }[target.state];
  return (
    <Modal
      title="Add to knowledge graph"
      onClose={() => {
        if (!add.isPending) close();
      }}
      footer={
        <>
          <button className="btn ghost" disabled={add.isPending} onClick={close}>
            {message ? "Close" : "Cancel"}
          </button>
          {message && target ? (
            <Link className="btn" to={`/p/${target.id}/graph?tab=documents`}>
              Open graph documents
            </Link>
          ) : (
            <button
              className="btn"
              disabled={!target || !preview.data || add.isPending}
              onClick={() => {
                if (target && preview.data) add.mutate({ id: target.id, checksum: preview.data.checksum });
              }}
            >
              {add.isPending ? "Adding…" : "Add document"}
            </button>
          )}
        </>
      }
    >
      <div className="reuse-document">
        <div>
          <strong>{source.name}</strong>
          <p>
            Project · {source.scopeName} · {source.status}
          </p>
        </div>
        {preview.isLoading && <LoadingState label="Checking original file…" />}
        <InlineError error={preview.error ?? add.error} />
        {preview.data && (
          <>
            <small>SHA-256 · {preview.data.checksum}</small>
            {targets.length ? (
              <label className="field">
                <span>Destination graph</span>
                <select
                  value={target?.id ?? ""}
                  disabled={add.isPending || add.isSuccess}
                  onChange={(e) => {
                    setChoice(e.target.value);
                    add.reset();
                  }}
                >
                  <option value="">Choose a graph</option>
                  {targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <Link to={`/p/${pid}/graphs`}>Create a managed graph first →</Link>
            )}
            {target?.sameName && !message && (
              <p className="banner warn">
                A different file has this name. Adding it creates a separate source. To replace the existing file, use Graph documents.
              </p>
            )}
            {message ? (
              <p role="status">{message}</p>
            ) : (
              <p>
                The graph stores its own copy ({preview.data.sizeBytes.toLocaleString()} bytes) and prepares it again. Changes to the
                project file won’t update the graph.
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
