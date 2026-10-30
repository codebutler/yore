export async function canCommitSubscription(
  id: string,
  path: string,
  current: () => { path: string; subscription?: unknown } | undefined,
  exists: () => Promise<boolean>,
): Promise<boolean> {
  const active = current();
  if (!active?.subscription || active.path !== path) return false;
  if (!(await exists())) return false;
  const afterStat = current();
  return !!afterStat?.subscription && afterStat.path === path;
}

export async function settleSubscriptionRefresh(
  id: string,
  refresh: () => Promise<void>,
  trace: (id: string, error: unknown) => void,
): Promise<void> {
  try {
    await refresh();
  } catch (error) {
    try {
      trace(id, error);
    } catch (traceError) {
      console.error("[calendar] subscription refresh and trace failed", error, traceError);
    }
  }
}
