import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// One Container application per agent runtime image. Sessions are routed to
// individual instances by the AgentContainer Durable Object (getByName).
const agentRuntime = defineContainer({
  name: "flow-studio-agent-runtime",
  // Per-session agent environments: the DO picks the image and instance size.
  schedulingPolicy: "durable-object",
  images: { base: { dockerfile: "./Dockerfile" } },
  observability: { logs: { enabled: true } },
});

export default defineConfig({
  accountId: "f8edf0def07a5231ec25bd1ebf34c413",
  worker: {
    name: "flow-studio-agent-gateway",
    entrypoint,
    compatibilityDate: "2026-12-31",
    exports: {
      AgentContainer: exports.durableObject({
        storage: "sqlite",
        container: agentRuntime,
      }),
    },
    env: {
      AGENT_CONTAINER: bindings.durableObject({
        worker: "flow-studio-agent-gateway",
        exportName: "AgentContainer",
      }),
      AGENT_GATEWAY_SECRET: bindings.secret(),
      AGENT_MEDIA: bindings.r2({ name: "flow-studio-media" }),
      AGENT_R2_PREFIX: bindings.text("agent/"),
      AGENT_CONTAINER_PORT: bindings.text("8080"),
      AGENT_AI: bindings.ai(),
      AGENT_MODEL: bindings.text("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
      AGENT_MAX_ITERATIONS: bindings.text("4"),
      AGENT_MAX_CREDITS: bindings.text("20"),
    },
  },
  containers: [agentRuntime],
});
