import { expect, it, vi } from "vitest";
import { startApp } from "./helpers";
import { seedPizza } from "./pizzaFixture";
import { createLocalStore } from "../server/store/local";
import { silentLogger } from "../server/services/context";
import { reuseDocument } from "../server/modules/documents/documentReuse";
import { MAX_UPLOAD_BYTES } from "../server/config";
import type { ProjectDocument, Project } from "../shared/contracts/project";
import type { CorpusUpload } from "../src/lib/corpusApi";

it("reuses exact Pizza bytes only from the authorized parent and never moves a previous head", async () => {
  const app = await startApp();
  try {
    const { parent, graph, c, cp } = await seedPizza(app);
    const root = "/api/projects/" + parent.id;
    const source = (await c.upload(root + "/documents", "special.txt", "Margherita special.")).body.document as ProjectDocument;
    const body = { documentId: source.id, expectedChecksum: source.checksum };
    const url = cp + "/documents/from-project";
    const preview = root + "/documents/" + source.id + "/reuse";
    expect((await c.json("GET", preview)).body).toMatchObject({ checksum: source.checksum, targets: [{ id: graph.id }] });
    expect((await app.as("bob").json("GET", preview)).status).toBe(404);
    expect((await app.as("bob").json("POST", url, body)).status).toBe(404);
    expect((await c.json("POST", url, { ...body, expectedChecksum: "0".repeat(64) })).status).toBe(409);
    expect((await c.json("POST", root + "/corpus/documents/from-project", body)).status).toBe(404);
    const other = (await c.json<{ project: Project }>("POST", "/api/projects", { name: "Other" })).body.project;
    const outside = (await c.upload("/api/projects/" + other.id + "/documents", "other.txt", "Margherita special.")).body
      .document as ProjectDocument;
    expect((await c.json("POST", url, { ...body, documentId: outside.id, parentId: other.id })).status).toBe(404);
    const add = () => c.json<CorpusUpload>("POST", url, body);
    const both = await Promise.all([add(), add()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const { document, member } = both[0].body;
    expect(document.id).not.toBe(source.id);
    expect(both[1].body.document.id).toBe(document.id);
    expect((await add()).body).toMatchObject({ state: "current", duplicate: true });
    const replacement = await c.upload(cp + "/documents?member=" + member.id, "special.txt", "New toppings.", false);
    expect((await add()).body).toMatchObject({
      state: "historical",
      document: { id: document.id },
      member: { headDocumentId: (replacement.body.document as ProjectDocument).id },
    });
    await c.json("PUT", cp + "/members/" + member.id, { removed: true });
    expect((await add()).body).toMatchObject({ state: "removed", member: { removed: true } });
    expect((await c.json("DELETE", root + "/documents/" + source.id)).status).toBeLessThan(300);
    expect((await add()).status).toBe(404);
    expect(await (await c.get("/api/projects/" + graph.id + "/documents/" + document.id + "/file")).text()).toBe("Margherita special.");
  } finally {
    await app.close();
  }
});

it("checks original availability, size, integrity and quota and cleans up a failed graph attachment", async () => {
  const app = await startApp();
  try {
    const { parent, graph, c } = await seedPizza(app);
    const user = { id: "alice" };
    const store = createLocalStore(app.dataDir).forUser(user);
    const context = { store, user, log: silentLogger, requestId: "test", now: () => new Date() };
    const source = (await c.upload("/api/projects/" + parent.id + "/documents", "extra.txt", "Fresh pizza.")).body
      .document as ProjectDocument;
    const add = () => reuseDocument(context, graph.id, source.id, source.checksum);
    const get = vi.spyOn(store.blobs, "get");
    get.mockResolvedValueOnce(null);
    await expect(add()).rejects.toMatchObject({ status: 410 });
    get.mockResolvedValueOnce(Buffer.from("Different bytes"));
    await expect(add()).rejects.toMatchObject({ status: 409 });
    vi.spyOn(store.documents, "get").mockResolvedValueOnce({ ...source, sizeBytes: MAX_UPLOAD_BYTES + 1 });
    await expect(add()).rejects.toMatchObject({ status: 413 });
    vi.spyOn(store, "usage").mockResolvedValueOnce({ usedBytes: Number.MAX_SAFE_INTEGER, projects: 2, documents: 3 });
    await expect(add()).rejects.toMatchObject({ status: 507 });
    const put = vi.spyOn(store.blobs, "put");
    vi.spyOn(store.projects, "compareAndSwapSettings").mockRejectedValueOnce(new Error("attachment failed"));
    await expect(add()).rejects.toThrow("attachment failed");
    expect(await store.documents.list(graph.id)).toHaveLength(2);
    expect(await store.blobs.get(put.mock.calls[0][0])).toBeNull();
    expect((await add()).duplicate).toBe(false);
  } finally {
    await app.close();
  }
});
