// What Wrench tells the user after moving drafts it could not open to the
// Trash (index.ts's cold-launch restore). Pure, so it is bun-testable.

import { WRONG_VERSION } from "../../sdk/wren/runtime/project-model.ts";

/** One notice for every draft trashed in a launch; `messages` are their load
 *  errors. Drafts an older Wrench saved are the expected case and are named as
 *  such; any other failure is described without guessing a cause. */
export function trashedDraftsNotice(messages: readonly string[]): string {
  const n = messages.length;
  const older = messages.every((m) => m === WRONG_VERSION);
  const what =
    n === 1
      ? older
        ? "A draft from an older version of Wrench couldn’t be opened. It is in the Trash."
        : "A draft couldn’t be opened. It is in the Trash."
      : older
        ? `${String(n)} drafts from an older version of Wrench couldn’t be opened. They are in the Trash.`
        : `${String(n)} drafts couldn’t be opened. They are in the Trash.`;
  return what;
}
