// What a document window says when its save fails (documentSaveFailed in
// sdk/system/documents.ts): why the edits are not in the file, and how to
// keep them. Pure, so the wording is tested headlessly.
import type { ExporterCfg } from "../model.ts";

export interface SaveFailureNotice {
  readonly title: string;
  readonly text: string;
  /** The button that writes the edits to a new file, if the app can. */
  readonly action: string | null;
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}

/** The button that keeps edits the file does not have, in a new file; null
 *  for an app that cannot. */
export function recoveryAction(
  recovery: ExporterCfg["recovery"] | undefined,
  formatLabel: string | undefined,
): string | null {
  if (!recovery || !formatLabel) return null;
  return recovery.full ? "Save a Copy…" : `Export as ${formatLabel}…`;
}

/** What a window says that stays unsaved and has left its session, when the user
 *  knows already that it is not saved. */
export function sharingEndedText(name: string): string {
  return `“${name}” is no longer shared.`;
}

/** What the user is told of a document whose window went with its app before it
 *  was saved: its save failed, or was still under way. */
export function notSavedText(name: string, outcome: "failed" | "late"): string {
  return outcome === "failed"
    ? `Your latest changes to “${name}” were not saved.`
    : `Your latest changes to “${name}” may be missing. Open it to check.`;
}

/** The notice for a failed save of the document `name` in `appLabel`.
 *  `formatLabel` names the recovery export's format ("Plain Text"). A
 *  recovery that keeps everything is a copy; one that does not is called an
 *  export, with what it lacks. `sharingEnded`: the window was closing, and has
 *  left its session. */
export function saveFailureNotice(
  name: string,
  appLabel: string,
  error: unknown,
  recovery: ExporterCfg["recovery"] | undefined,
  formatLabel: string | undefined,
  sharingEnded = false,
): SaveFailureNotice {
  const code = errorCode(error);
  const why =
    code === "ENOENT"
      ? "The file was replaced or removed."
      : code === "ECHANGED"
        ? "Another program changed the file."
        : code === "EMOVED"
          ? "Its folder was replaced."
          : code === "EROFS" || code === "EACCES" || code === "EPERM"
            ? "The file is read-only."
            : code === "EFBIG"
              ? "The document is too large."
              : code === "ETIMEDOUT"
                ? "Saving takes too long."
                : "Something went wrong.";
  const kept = `Closing the window loses them.${sharingEnded ? " Sharing has ended." : ""}`;
  if (!recovery || !formatLabel)
    return {
      title: appLabel,
      text: `Your latest changes to “${name}” are not saved. ${why} ${kept}`,
      action: null,
    };
  const how = recovery.full
    ? "Save a copy to keep them."
    : `Export to keep them, but ${recovery.loses}.`;
  return {
    title: appLabel,
    text: `Your latest changes to “${name}” are not saved. ${why} ${how} ${kept}`,
    action: recoveryAction(recovery, formatLabel),
  };
}
