/** What the user decided of a window that closes. */
export interface DocumentClosing {
  /** The latest edits were given up, or saved elsewhere: the file may lack
   *  them. */
  readonly discards: boolean;
}

/** DOM-free authorization step used by the document close policy. A rejected
 * delete confirmation leaves persistence untouched. An accepted close awaits
 * the last save, which must succeed unless the user gave the edits up: its
 * failure is deliberately propagated so the window system cannot publish or
 * release the window. Then the document owner's teardown hook runs; nothing is
 * at stake any more, so its failure does not hold the window. */
export async function authorizeDocumentClose(options: {
  readonly draft: boolean;
  readonly edited: boolean;
  /** True: the draft is deleted. "kept": it is a document now. */
  readonly confirmDelete: () => Promise<boolean | "kept">;
  /** Edits a failed save left in the window: closing loses them, so it asks. */
  readonly unsaved?: boolean;
  readonly confirmDiscard?: () => Promise<boolean>;
  /** Whether a failed save has to be followed by that question at once. */
  readonly asksAfter?: (error: unknown) => boolean;
  /** Writes what the window holds; rejects when it could not. */
  readonly save?: () => Promise<void>;
  readonly beforeClose?: (closing: DocumentClosing) => void | Promise<void>;
  readonly current?: () => boolean;
}): Promise<boolean> {
  const current = options.current ?? (() => true);
  let discards = false;
  if (!current()) return false;
  if (options.unsaved && options.confirmDiscard) {
    const confirmed = await options.confirmDiscard();
    if (!current() || !confirmed) return false;
    discards = true;
  }
  if (options.draft && options.edited) {
    const confirmed = await options.confirmDelete();
    if (!current() || !confirmed) return false;
    discards = confirmed !== "kept";
  }
  if (!current()) return false;
  try {
    await options.save?.();
  } catch (error) {
    if (!discards) {
      if (!options.asksAfter?.(error) || !(await options.confirmDiscard?.())) throw error;
      discards = true;
    }
  }
  if (!current()) return false;
  try {
    await options.beforeClose?.({ discards });
  } catch (error) {
    console.error("[documents] a closing window's teardown failed:", error);
  }
  return current();
}
