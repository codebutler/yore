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

/** The notice for a failed save of the document `name` in `appLabel`.
 *  `formatLabel` names the recovery export's format ("Plain Text"). A
 *  recovery that keeps everything is a copy; one that does not is called an
 *  export, with what it lacks. */
export function saveFailureNotice(
  name: string,
  appLabel: string,
  error: unknown,
  recovery: ExporterCfg["recovery"] | undefined,
  formatLabel: string | undefined,
): SaveFailureNotice {
  const code = errorCode(error);
  const why =
    code === "ENOENT"
      ? "Its file was replaced or removed outside Yore, so they were not written over it."
      : code === "ECHANGED"
        ? "Another program changed its file, so they were not written over that. To see the change, close the window without saving and open the file again."
        : code === "EROFS" || code === "EACCES" || code === "EPERM"
          ? "Its file can't be written."
          : "The save failed.";
  const kept = "The window keeps them until it is closed.";
  if (!recovery || !formatLabel)
    return {
      title: appLabel,
      text: `Your latest changes to “${name}” are not saved. ${why} ${kept}`,
      action: null,
    };
  const how = recovery.full
    ? `Save a Copy writes them to a new ${formatLabel} file.`
    : `Export as ${formatLabel} writes them to a new file, but ${recovery.loses}.`;
  return {
    title: appLabel,
    text: `Your latest changes to “${name}” are not saved. ${why} ${how} ${kept}`,
    action: recovery.full ? "Save a Copy…" : `Export as ${formatLabel}…`,
  };
}
