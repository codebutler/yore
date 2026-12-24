// Joining a shared folder from a `sync:join?…` link. A link can come from
// anybody's page, message or document, so following one only asks: which
// folder, where it goes on this computer, and what joining lets others do.
// Settings ▸ Sync's own Join button is the user's act and does not come here.

import { confirmDialog } from "../dialog.ts";
import { joinShare, shares, type SyncShare } from "../sync.ts";
import { isFolderTaken, newShareRoot } from "./internal/placing.ts";
import { DEFAULT_SHARE_NAME, parseSyncJoinParams } from "./invite.ts";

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
  const owner = `${params.hostPubkey.slice(0, 8)}…${params.hostPubkey.slice(-8)}`;
  const yours =
    params.role === "read-only"
      ? "Your own changes are not sent to them."
      : "So can you, for everybody.";
  let refused: { localRoot: string; error: unknown } | null = null;
  for (;;) {
    const localRoot = await newShareRoot(name, await shares());
    // Asked again, the same question would have the same end.
    if (refused?.localRoot === localRoot) throw refused.error;
    const join = await confirmDialog(
      `Join the shared folder “${name}”?\n\nIts owner is ${owner}. Join only if you were expecting this invite.\n\nIt will be in a new folder on this computer, ${localRoot}, and its members can add, change and delete the files in it. ${yours}`,
      { title: "Join This Shared Folder?", okLabel: "Join", defaultButton: "cancel" },
    );
    if (!join) return null;
    // The folder may be in use by now: by another link agreed to meanwhile, or
    // by the user. Then the question names the next one.
    if ((await newShareRoot(name, await shares())) !== localRoot) continue;
    try {
      return await joinShare(link, { localRoot });
    } catch (error) {
      if (!isFolderTaken(error)) throw error;
      refused = { localRoot, error };
    }
  }
}
