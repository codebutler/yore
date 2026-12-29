/** What the user decided of a window that closes. */
export interface DocumentClosing {
  /** The latest edits are given up, or saved elsewhere: a save that fails now
   *  loses nothing the user counts on. */
  readonly discards: boolean;
}

/** The last save of a closing window. One that fails rejects, which keeps the
 *  window and its edits, unless the user gave them up. */
export async function saveBeforeClose(
  closing: DocumentClosing,
  save: () => void | Promise<void>,
): Promise<void> {
  try {
    await save();
  } catch (error) {
    if (!closing.discards) throw error;
  }
}

/** DOM-free authorization step used by the document close policy. A rejected
 * delete confirmation leaves persistence untouched. An accepted close awaits
 * the document owner's exact save/teardown hook; its failure is deliberately
 * propagated so the window system cannot publish or release the window. */
export async function authorizeDocumentClose(options: {
  readonly draft: boolean;
  readonly edited: boolean;
  /** True: the draft is deleted. "kept": it is a document now. */
  readonly confirmDelete: () => Promise<boolean | "kept">;
  /** Edits a failed save left in the window: closing loses them, so it asks. */
  readonly unsaved?: boolean;
  readonly confirmDiscard?: () => Promise<boolean>;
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
  await options.beforeClose?.({ discards });
  return current();
}
