/** Session-owned browser database caches. App shutdown runs before retirement;
 * pending opens are awaited and no late caller can reacquire a retired handle. */
const owners = new Set<() => Promise<void>>();
let retirement: Promise<void> | null = null;

export function createBrowserDatabaseCache(
  open: () => Promise<IDBDatabase>,
): () => Promise<IDBDatabase> {
  let pending: Promise<IDBDatabase> | null = null;
  const close = async () => {
    const db = await pending;
    db?.close();
  };
  return () => {
    if (retirement) return Promise.reject(new Error("Browser database session has ended"));
    if (!pending) {
      owners.add(close);
      pending = Promise.resolve().then(open);
    }
    return pending;
  };
}

/** Terminal teardown only. Do not call for ordinary app close/reopen. */
export function closeSessionDatabases(): Promise<void> {
  return (retirement ??= Promise.resolve().then(async () => {
    const results = await Promise.allSettled([...owners].map((close) => close()));
    owners.clear();
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Browser database cleanup failed");
  }));
}
