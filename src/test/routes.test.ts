import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { routeTree } from "@/routeTree.gen";

function leaf(path: string) {
  const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
  return router.matchRoutes(path);
}

describe("routes", () => {
  it.each(["/", "/auth", "/reset-password", "/prompts", "/credits"])(
    "%s is a public page",
    (path) => {
      const matches = leaf(path);
      expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
      expect(matches.some((m) => m.routeId === "/_authenticated")).toBe(false);
    },
  );

  it.each(["/library", "/queue", "/admin", "/editor"])(
    "%s sits behind the sign-in gate",
    (path) => {
      expect(leaf(path).some((m) => m.routeId === "/_authenticated")).toBe(true);
    },
  );

  it("has the internal worker endpoint", () => {
    expect(leaf("/api/public/worker/tick").at(-1)?.routeId).toBe("/api/public/worker/tick");
  });
});

describe("worker endpoint", () => {
  it("refuses callers without the server-only scheduler secret", async () => {
    const { authenticateCronRequest } = await import("@/integrations/supabase/cron-auth");
    process.env["LOVABLE_CRON_SECRET"] = "test-secret-value";
    const call = (auth?: string) =>
      authenticateCronRequest(
        new Request("https://x.test/api/public/worker/tick", {
          method: "POST",
          ...(auth ? { headers: { authorization: auth } } : {}),
        }),
      );
    expect((await call())?.status).toBe(401);
    expect((await call("Bearer sb_publishable_anything"))?.status).toBe(401);
    expect(await call("Bearer test-secret-value")).toBeNull();
    delete process.env["LOVABLE_CRON_SECRET"];
  });
});
