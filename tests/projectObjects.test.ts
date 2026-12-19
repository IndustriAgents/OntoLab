import { expect, it } from "vitest";
import { seedPizza } from "./pizzaFixture";
import { startApp, driveRun } from "./helpers";
import type { ObjectPage, ActivitySummary } from "../shared/contracts/projectObjects";
import type { RunView } from "../shared/contracts/project";
import { objectActions } from "../src/lib/projectObjects";

it("lists only authorized project metadata and opens the correct Pizza objects", async () => {
  const app = await startApp();
  try {
    const { c, graph, original, parent, cp } = await seedPizza(app);
    const root = "/api/projects/" + parent.id;
    const read = async (query: string) => (await c.json<ObjectPage>("GET", root + "/objects?view=" + query)).body;
    const library = await read("library&q=lunch");
    expect(library.total).toBe(2);
    expect(JSON.stringify(library)).not.toMatch(/storagePath|checksum|preprocessing|ownerId|Roma is/);
    const source = library.items.find((o) => o.scopeId === graph.id)!;
    expect(objectActions(source)[0].to).toBe("/p/" + graph.id + "/graph?tab=documents&doc=" + source.id);
    expect((await read("library&scope=" + graph.id)).total).toBe(2);
    expect((await read("library&scope=unknown")).total).toBe(0);
    expect((await app.as("bob").json("GET", root + "/objects?view=library")).status).toBe(404);
    expect((await app.as("bob").json("GET", root + "/active-work")).status).toBe(404);
    expect((await c.json("GET", root + "/objects?view=library&page=-1")).status).toBe(400);
    const { hash } = (await c.json<{ hash: string }>("POST", cp + "/plan", {})).body;
    const { run } = (await c.json<{ run: RunView }>("POST", cp + "/updates", { hash })).body;
    const work = (await c.json<ActivitySummary[]>("GET", root + "/active-work")).body;
    expect(work).toMatchObject([{ scope: { id: graph.id }, run: { id: run.id } }]);
    expect(JSON.stringify(work)).not.toMatch(/baseContent|steps"|prompt/);
    const draft = await driveRun(c, graph.id, run.id);
    const review = await read("review");
    expect(review.items).toHaveLength(2);
    expect(review.items.find((i) => i.kind === "projectGraph")?.id).toBe(original.resultRevisionId);
    const managed = review.items.find((i) => i.kind === "managedGraph")!;
    expect(objectActions(managed)[0].to).toBe("/p/" + graph.id + "/graph?tab=updates&rev=" + draft.resultRevisionId);
    expect((await c.json("GET", root + "/active-work")).body).toEqual([]);
    const member = graph.settings.corpus!;
    expect(member.parentProjectId).toBe(parent.id);
    for (let i = 0; i < 23; i++) await c.upload(root + "/documents", "extra" + i + ".txt", "Extra " + i, false);
    expect((await read("library")).items).toHaveLength(25);
    expect((await read("library&page=2")).items).toHaveLength(1);
  } finally {
    await app.close();
  }
});
