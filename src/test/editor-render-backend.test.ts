import { afterEach, expect, it, vi } from "vitest";
import { dockerSandboxCreds } from "@/lib/server/env.server";

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, "docker", "cpanel", "unexpected"])(
  "requires Docker credentials regardless of legacy backend %s",
  (backend) => {
    vi.stubEnv("RENDER_BACKEND", backend);
    vi.stubEnv("DOCKER_ID", "test");
    vi.stubEnv("DOCKER_PAT", "");
    expect(dockerSandboxCreds()).toBeNull();
    vi.stubEnv("DOCKER_PAT", "test");
    expect(dockerSandboxCreds()).not.toBeNull();
    vi.stubEnv("DOCKER_ID", "");
    expect(dockerSandboxCreds()).toBeNull();
  },
);
