import type { OntologyRevision, RunView } from "./project";

interface Item {
  id: string;
  scopeId: string;
  scopeName: string;
  name: string;
  date: string;
}
export interface SourceItem extends Item {
  kind: "document";
  managed: boolean;
  status: "preparing" | "ready" | "failed" | "unprepared";
  chunks: number;
  version?: number;
}
export interface DraftItem extends Item {
  kind: "ontology" | "projectGraph" | "managedGraph";
  stale: boolean;
  candidates?: number;
  classes: number;
  entities: number;
  alignmentRunId?: string;
}
export type ProjectItem = SourceItem | DraftItem;
export type ObjectView = "library" | "review";
export interface ObjectPage {
  items: ProjectItem[];
  total: number;
  page: number;
  pages: number;
  scopes: { id: string; name: string; requestedOntologyVersion?: number | null }[];
}
export interface ActivitySummary {
  scope: { id: string; name: string };
  run: Pick<RunView, "id" | "kind" | "status" | "resultRevisionId" | "baseRevisionId" | "updatedAt" | "completedSteps" | "resumable"> & {
    stepCount: number;
  };
}

export interface ReusePreview {
  checksum: string;
  sizeBytes: number;
  targets: { id: string; name: string; sameName?: boolean; state?: "current" | "historical" | "removed"; version?: number }[];
}

export const graphPageSize = 20;
export type GraphResult = Pick<OntologyRevision, "id" | "parentId" | "number" | "status" | "summary"> & {
  stats: { individuals: number };
};
export interface GraphCard {
  id: string;
  current: string | null;
  results: GraphResult[];
}
