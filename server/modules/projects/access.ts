import type { Project } from "../../../shared/contracts/project.ts";
import { HttpError } from "../../http.ts";
import { NotFoundError } from "../../store/types.ts";
import { iso, type ServiceCtx } from "../../services/context.ts";

export async function requireProject(ctx: ServiceCtx, id: string): Promise<Project> {
  const p = await ctx.store.projects.get(id).catch((e) => {
    if (e instanceof NotFoundError) return null;
    throw e;
  });
  if (!p) throw new HttpError(404, "Project not found.");
  return p;
}

export async function touchProject(ctx: ServiceCtx, id: string): Promise<void> {
  await ctx.store.projects.update(id, { updatedAt: iso(ctx.now()) });
}
