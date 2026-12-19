import type { ActivitySummary, ObjectPage, ObjectView, ProjectItem } from "../../shared/contracts/projectObjects";
import { graphResultHref, graphReviewHref } from "../../shared/domain/runNavigation";
import { request } from "./http";

export function objectPage(pid: string, view: ObjectView, params = new URLSearchParams()) {
  const query = new URLSearchParams({ view });
  for (const key of ["q", "page", "scope"]) if (params.get(key)) query.set(key, params.get(key)!);
  return {
    queryKey: ["objects", pid, query.toString()],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request<ObjectPage>("GET", `api/projects/${encodeURIComponent(pid)}/objects?${query}`, { signal }),
    refetchOnMount: "always" as const,
    refetchInterval: 15000,
  };
}
export function activitySummary(pid: string) {
  return {
    queryKey: ["active-work", pid],
    queryFn: () => request<ActivitySummary[]>("GET", `api/projects/${encodeURIComponent(pid)}/active-work`),
    refetchInterval: 15000,
  };
}

export function objectActions(item: ProjectItem) {
  const base = "/p/" + encodeURIComponent(item.scopeId),
    id = encodeURIComponent(item.id);
  if (item.kind === "document") {
    const source = item.managed ? base + "/graph?tab=documents" : base + "/workflows/tbox?start=documents&step=sources";
    if (item.status === "failed" || item.status === "preparing")
      return [{ label: item.status === "failed" ? "Check source" : "View progress", to: source }];
    return [{ label: "Inspect", to: item.managed ? source + "&doc=" + id : base + "/documents?doc=" + id }];
  }
  if (item.kind === "ontology")
    return [
      {
        label: item.alignmentRunId ? "Review alignment" : "Review ontology",
        to: item.alignmentRunId
          ? base + "/workflows/alignment?step=merge&run=" + encodeURIComponent(item.alignmentRunId) + "&rev=" + id
          : base + "/ontology?tab=review&rev=" + id,
      },
    ];
  const explore = { label: "Explore", to: graphResultHref(item.scopeId, item.id) };
  return item.kind === "managedGraph" ? [{ label: "Review changes", to: graphReviewHref(item.scopeId, item.id) }, explore] : [explore];
}
