// Joining a shared folder from a `sync:join?…` link. A link can come from
// anybody's page, message or document, so following one only asks: which
// folder, where it goes on this computer, and what joining lets others do.
// Settings ▸ Sync's own Join button is the user's act and does not come here.

import { confirmDialog } from "../dialog.ts";
import { joinShare, shares, type SyncShare } from "../sync.ts";
import { DEFAULT_SHARE_NAME, parseSyncJoinParams } from "./invite.ts";
import { newShareRoot } from "./roots.ts";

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
  const roots = (await shares()).map((share) => share.localRoot);
  const localRoot = await newShareRoot(name, roots);
  const owner = `${params.hostPubkey.slice(0, 8)}…${params.hostPubkey.slice(-8)}`;
  const yours =
    params.role === "read-only"
      ? "Your own changes are not sent to them."
      : "So can you, for everybody.";
  const join = await confirmDialog(
    `Join the shared folder “${name}”?\n\nIts owner is ${owner}. Join only if you were expecting this invite.\n\nIt will be in a new folder on this computer, ${localRoot}, and its members can add, change and delete the files in it. ${yours}`,
    { title: "Join This Shared Folder?", okLabel: "Join", defaultButton: "cancel" },
  );
  return join ? joinShare(link, { localRoot }) : null;
}
