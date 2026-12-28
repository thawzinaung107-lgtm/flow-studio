import { afterEach, expect, it, vi } from "vitest";
import { editorRenderBackend } from "@/lib/server/env.server";

afterEach(() => vi.unstubAllEnvs());

it("uses Docker rendering by default", () => {
  expect(editorRenderBackend()).toBe("docker");
});

it("only selects the explicit cPanel fallback", () => {
  vi.stubEnv("RENDER_BACKEND", "cpanel");
  expect(editorRenderBackend()).toBe("cpanel");
  vi.stubEnv("RENDER_BACKEND", "unexpected");
  expect(editorRenderBackend()).toBe("docker");
});
