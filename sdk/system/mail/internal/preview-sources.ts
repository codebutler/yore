// Which module draws letters of a kind that no app declares (a service's
// cards, the calendar's invitations): a leaf, so a composition root can say
// so at boot without loading Mail's preview machinery. previews.ts reads it
// the first time a letter of such a kind is shown.

const sources = new Map<string, () => Promise<void>>();

/**
 * Says which module draws letters of `kinds`: `load` registers their
 * renderers, and runs (once, again after a failure) the first time a letter
 * of one of them is shown with no renderer yet. An app declares its kinds in
 * `mailKinds` instead. Returns a function that takes the registration back.
 */
export function registerPreviewSource(
  kinds: readonly string[],
  load: () => Promise<void>,
): () => void {
  let loading: Promise<void> | null = null;
  const once = () =>
    (loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    }));
  for (const kind of kinds) sources.set(kind, once);
  return () => {
    for (const kind of kinds) if (sources.get(kind) === once) sources.delete(kind);
  };
}

/** The loader registered for `kind`, or null. */
export function previewSourceFor(kind: string): (() => Promise<void>) | null {
  return sources.get(kind) ?? null;
}
