/** DOM-free authorization step used by the document close policy. A rejected
 * delete confirmation leaves persistence untouched. An accepted close awaits
 * the document owner's exact save/teardown hook; its failure is deliberately
 * propagated so the window system cannot publish or release the window. */
export async function authorizeDocumentClose(options: {
  readonly draft: boolean;
  readonly edited: boolean;
  readonly confirmDelete: () => Promise<boolean>;
  /** Edits a failed save left in the window: closing loses them, so it asks. */
  readonly unsaved?: boolean;
  readonly confirmDiscard?: () => Promise<boolean>;
  readonly beforeClose?: () => void | Promise<void>;
  readonly current?: () => boolean;
}): Promise<boolean> {
  const current = options.current ?? (() => true);
  if (!current()) return false;
  if (options.unsaved && options.confirmDiscard) {
    const confirmed = await options.confirmDiscard();
    if (!current() || !confirmed) return false;
  }
  if (options.draft && options.edited) {
    const confirmed = await options.confirmDelete();
    if (!current() || !confirmed) return false;
  }
  if (!current()) return false;
  await options.beforeClose?.();
  return current();
}
