interface ReadinessOptions {
  port: number;
  inactivityTimeout: number;
}

type ContainerInstance = NonNullable<DurableObjectState["container"]>;

export function rewriteRequestForContainer(request: Request): Request {
  const url = new URL(request.url);
  url.protocol = "http:";
  url.host = "container";
  const forwarded = new Request(url, request);
  forwarded.headers.delete("host");
  return forwarded;
}

// start() returns before the process is listening, so poll /health first.
export async function waitForPort(
  container: ContainerInstance,
  options: ReadinessOptions,
): Promise<void> {
  await container.setInactivityTimeout(options.inactivityTimeout);
  const port = container.getTcpPort(options.port);
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await port.fetch("http://container/health");
      if (!response.ok) {
        throw new Error(`Health check returned ${response.status}`);
      }
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`Container did not become ready on port ${options.port}`, {
    cause: lastError,
  });
}

export async function ensureContainer(
  container: ContainerInstance,
  options: ReadinessOptions,
): Promise<void> {
  if (!container.running) {
    // No outbound internet: the tool registry is local-only in Phase 2.
    container.start({
      image: container.images.base,
      instance: "standard-1",
      enableInternet: false,
    });
  }
  await waitForPort(container, options);
}

/** JSON call into the container. Throws on non-2xx so the run can record a failed step. */
export async function containerJson<T>(
  container: ContainerInstance,
  port: number,
  path: string,
  payload?: unknown,
  sessionId?: string,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (payload !== undefined) headers["content-type"] = "application/json";
  // The container rejects POST /step and /run without a valid x-agent-session.
  if (sessionId) headers["x-agent-session"] = sessionId;
  const response = await container.getTcpPort(port).fetch(`http://container${path}`, {
    method: payload === undefined ? "GET" : "POST",
    headers: Object.keys(headers).length ? headers : undefined,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`container ${path} returned ${response.status}: ${detail}`);
  }
  return (await response.json()) as T;
}
