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
