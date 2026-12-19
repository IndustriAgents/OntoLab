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
