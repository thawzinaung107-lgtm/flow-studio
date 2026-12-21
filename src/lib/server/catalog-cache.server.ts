// Per process, with one in-flight read. Never serve an expired result on error.
export function cachePublicCatalog<T>(read: () => Promise<T>) {
  let cached: { value: T; expires: number } | undefined;
  let pending: Promise<T> | undefined;

  return async () => {
    if (cached && Date.now() < cached.expires) return cached.value;
    pending ??= read()
      .then((value) => {
        cached = { value, expires: Date.now() + 10_000 };
        return value;
      })
      .finally(() => { pending = undefined; });
    return pending;
  };
}
