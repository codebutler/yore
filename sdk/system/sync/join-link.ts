// Joining a shared folder from a `sync:join?…` link. A link can come from
// anybody's page, message or document, so following one only asks: which
// folder, where it goes on this computer, and what joining lets others do.
// Settings ▸ Sync's own Join button is the user's act and does not come here.

import { YoreError } from "../../std/errors.ts";
import { confirmDialog } from "../dialog.ts";
import { folder, stat } from "../files.ts";
import { joinShare, shares, type SyncShare } from "../sync.ts";
import { FOLDER_TAKEN, folderTaken, refuseInside } from "./internal/placing.ts";
import { DEFAULT_SHARE_NAME, parseSyncJoinParams } from "./invite.ts";

/**
 * A folder for a share called `name` that nothing here uses yet: `name` in
 * the sync folder, numbered when that is taken. Two shares in one folder
 * would hand each one's files to the other's members, and so would a folder
 * the user already keeps things in.
 */
export async function freeSyncFolder(
  name: string,
  used: ReadonlyArray<{ readonly localRoot: string }>,
): Promise<string> {
  refuseInside(folder("sync"), used);
  const base = `${folder("sync")}/${name}`;
  for (let n = 1; ; n++) {
    const path = n === 1 ? base : `${base} ${String(n)}`;
    if (folderTaken(path, used)) continue;
    if (!(await stat(path).catch(() => null))) return path;
  }
}

/** Asks whether to join the folder `link` shares, and joins it. Null when the
 *  user said no, or the link is not a sync invite. */
export async function joinFromLink(link: string): Promise<SyncShare | null> {
  let params: ReturnType<typeof parseSyncJoinParams> = null;
  try {
    params = parseSyncJoinParams(new URL(link.trim()));
  } catch {
    params = null;
  }
  if (!params) return null;
  const name = params.name ?? DEFAULT_SHARE_NAME;
  const yours =
    params.role === "read-only"
      ? "Your own changes are not sent to them."
      : "So can you, for everybody.";
  for (;;) {
    const localRoot = await freeSyncFolder(name, await shares());
    const join = await confirmDialog(
      `Join the shared folder “${name}”?\n\nIt will be in ${localRoot}, and its members can add, change and delete the files in it. ${yours}`,
      { title: "Join This Shared Folder?", okLabel: "Join", defaultButton: "cancel" },
    );
    if (!join) return null;
    // The folder may be in use by now: by another link agreed to meanwhile, or
    // by the user. Then the question names the next one.
    if ((await freeSyncFolder(name, await shares())) !== localRoot) continue;
    try {
      return await joinShare(link, { localRoot });
    } catch (error) {
      if (!(error instanceof YoreError && error.code === FOLDER_TAKEN)) throw error;
    }
  }
}
