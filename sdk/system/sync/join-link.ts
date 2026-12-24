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
  const says =
    params.role === "read-only"
      ? "Its members can change and delete the files in it. Your changes are not sent."
      : "Everyone in it can change and delete the files in it.";
  for (;;) {
    const localRoot = await newShareRoot(name, await shares());
    const join = await confirmDialog(
      `Join the shared folder “${name}”?\n\n${says}\n\nOwner: ${owner}\nFolder: ${localRoot}`,
      { title: "Join Shared Folder", okLabel: "Join", defaultButton: "cancel" },
    );
    if (!join) return null;
    // The folder may be in use by now: by another link agreed to meanwhile, or
    // by the user. Then the question names the next one.
    if ((await newShareRoot(name, await shares())) !== localRoot) continue;
    try {
      return await joinShare(link, { localRoot });
    } catch (error) {
      // Asked again, the same question would have the same end.
      if (!isFolderTaken(error) || (await newShareRoot(name, await shares())) === localRoot)
        throw error;
    }
  }
}
