// Per process, with one in-flight read per loader. Studio and Editor use separate
// loaders so editor-only routes never populate the public Studio snapshot.
// Both are invalidated after provider settings/pricing changes. Never serve an expired result on error.
let revision = 0;
export function invalidatePublicCatalog() {
  revision++;
}

export function cachePublicCatalog<T>(read: () => Promise<T>) {
  let seen = revision;
  let cached: { value: T; expires: number } | undefined;
  let pending: Promise<T> | undefined;

  return async () => {
    if (seen !== revision) {
      seen = revision;
      cached = pending = undefined;
    }
    const started = revision;
    if (cached && Date.now() < cached.expires) return cached.value;
    pending ??= read()
      .then((value) => {
        if (started === revision) cached = { value, expires: Date.now() + 10_000 };
        return value;
      })
      .finally(() => {
        if (started === revision) pending = undefined;
      });
    return pending;
  };
}
