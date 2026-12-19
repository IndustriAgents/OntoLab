import { expect, it, vi } from "vitest";
import { Router } from "../server/router.ts";
import { startApp } from "./helpers.ts";

it("preserves ordered route registrations and execution policies", async () => {
  const add = vi.spyOn(Router.prototype, "add");
  try {
    const app = await startApp();
    try {
      expect(add.mock.calls.map(([method, path, , options]) => [method, path, JSON.stringify(options ?? {})].join(" "))).toMatchSnapshot();
    } finally {
      await app.close();
    }
  } finally {
    add.mockRestore();
  }
});

it("requires authentication for standalone services and rejects invalid input before inference", async () => {
  const app = await startApp();
  try {
    for (const service of ["decision", "embeddings", "lexical"]) {
      const url = "/api/services/" + service;
      expect((await app.as(null).json("POST", url, {})).status).toBe(401);
      expect((await app.as("alice").json("POST", url, {})).status).toBe(400);
    }
    expect((await app.as("alice").json("GET", "/api/projects")).body).toMatchObject({ projects: [] });
  } finally {
    await app.close();
  }
});
