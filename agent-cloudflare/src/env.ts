import type { AgentContainer } from "./agent-do.ts";

export interface Env {
  AGENT_CONTAINER: DurableObjectNamespace<AgentContainer>;
  AGENT_GATEWAY_SECRET: string;
  AGENT_MEDIA: R2Bucket;
  AGENT_R2_PREFIX: string;
  AGENT_CONTAINER_PORT: string;
  AGENT_AI: Ai;
  AGENT_MODEL: string;
  AGENT_MAX_ITERATIONS: string;
  AGENT_MAX_CREDITS: string;
}
