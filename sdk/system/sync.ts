// Folder sync, as a program sees it: the folders this desktop keeps in step
// with other desktops, starting or joining one, pausing and leaving. A
// share's invite is its capability (whoever holds it can join and read the
// folder), so a program never reads one without asking. The operations over
// full records (secrets included) are sync/internal/shares.ts; the engine
// and its status are sync/internal/. Settings ▸ Sync is the panel over the
// same calls; Wren's Sync is generated from this file. A per-path status
// watch for TypeScript views is sync/watch.ts.

/**
 * Folder sync: folders this desktop keeps in step with other desktops over YoreNet.
 *
 * A share is a folder in the home folder that one desktop starts and others join
 * with its invite; each change made on one reaches the rest. The invite is
 * the key: anyone who holds it can join and read the folder. So starting,
 * joining, leaving and reading an invite ask the user once per program;
 * listing shares and pausing are free.
 *
 * @example
 * ```wren
 * import "system/sync" for Sync
 * for (share in Sync.shares()) System.print("%(share.name) → %(share.localRoot)")
 * //> Recipes → /Home/Sync/Recipes
 * ```
 *
 * @wren-service
 */

import type { Program } from "./program/internal/program.ts";
import { syncWorkerTransport } from "./sync/internal/transport.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import { parseJoinParams } from "./sync/invite.ts";
import { getSyncStatus } from "./sync/internal/status.ts";
import type { ShareRecord } from "./sync/internal/shares.ts";

/** A folder this desktop syncs. */
export interface SyncShare {
  /** Its id (what `invite`, `leaveShare` and `setSharePaused` take). */
  readonly id: string;
  /** Its name. */
  readonly name: string;
  /** The folder kept in step. */
  readonly localRoot: string;
  /** Whether syncing is paused here. */
  readonly paused: boolean;
  /** When it last synced, in milliseconds since 1970, or null. */
  readonly lastSyncAt: number | null;
  /** Whether this desktop started it. */
  readonly isOwner: boolean;
}

/** Who is asking, and where a new share's folder goes. */
export interface SyncOptions {
  /** The folder to keep in step (default `<name>` in `folder("sync")`). */
  readonly localRoot?: string;
  /** The program asking (the caller supplies it). */
  readonly program?: Program;
}

/** Who is asking (the caller supplies it). */
export interface SyncCaller {
  /** The program asking. */
  readonly program?: Program;
}

async function loadSyncInternals() {
  const [sharesMod, keysMod] = await Promise.all([
    import("./sync/internal/shares.ts"),
    import("./identity/internal/keys.ts"),
  ]);
  return { sharesMod, keysMod };
}

function share(rec: ShareRecord, me: string | undefined): SyncShare {
  return {
    id: rec.id,
    name: rec.name,
    localRoot: rec.localRoot,
    paused: rec.paused === true,
    lastSyncAt: rec.lastSyncAt,
    isOwner: !!me && rec.creatorPubkey === me,
  };
}

/** The folders this desktop syncs. */
export async function shares(): Promise<SyncShare[]> {
  const remote = syncWorkerTransport();
  if (remote) return remote.shares();
  const { sharesMod, keysMod } = await loadSyncInternals();
  const me = keysMod.current()?.signingPubkey;
  return (await sharesMod.listShares()).map((rec) => share(rec, me));
}

/**
 * Starts syncing a folder called `name`; share its `invite` with the desktops you want in.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function createShare(name: string, options: SyncOptions = {}): Promise<SyncShare> {
  const remote = syncWorkerTransport();
  if (remote) return remote.createShare(name, options);
  await checkProgramMay(options.program, "sync");
  const { sharesMod, keysMod } = await loadSyncInternals();
  return share(
    await sharesMod.createShare({
      name,
      ...(options.localRoot ? { localRoot: options.localRoot } : {}),
    }),
    keysMod.current()?.signingPubkey,
  );
}

/**
 * Joins the share `invite` opens (a `sync:join?…` link); joining one this desktop is already in answers that one.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function joinShare(invite: string, options: SyncOptions = {}): Promise<SyncShare> {
  const remote = syncWorkerTransport();
  if (remote) return remote.joinShare(invite, options);
  let params: { secret: string; hostPubkey: string } | null = null;
  try {
    params = parseJoinParams(new URL(invite.trim()));
  } catch {
    params = null;
  }
  if (!params) throw new Error("Sync.joinShare: that is not a sync invite.");
  await checkProgramMay(options.program, "sync");
  const { sharesMod, keysMod } = await loadSyncInternals();
  return share(
    await sharesMod.joinShare({
      secret: params.secret,
      hostPubkey: params.hostPubkey,
      ...(options.localRoot ? { localRoot: options.localRoot } : {}),
    }),
    keysMod.current()?.signingPubkey,
  );
}

/**
 * The invite that joins the share `id`: whoever holds it can join and read the folder.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function invite(id: string, options: SyncCaller = {}): Promise<string> {
  const remote = syncWorkerTransport();
  if (remote) return remote.invite(id, options);
  await checkProgramMay(options.program, "sync");
  const { sharesMod } = await loadSyncInternals();
  const rec = await sharesMod.loadShare(id);
  if (!rec) throw new Error(`Sync.invite: no share "${id}".`);
  return sharesMod.inviteUrlFor(rec);
}

/**
 * Stops syncing the share `id` here (the folder's files stay).
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function leaveShare(id: string, options: SyncCaller = {}): Promise<void> {
  const remote = syncWorkerTransport();
  if (remote) return remote.leaveShare(id, options);
  await checkProgramMay(options.program, "sync");
  const { sharesMod } = await loadSyncInternals();
  await sharesMod.leaveShare(id);
}

/** Pauses or resumes syncing the share `id` on this desktop. */
export async function setSharePaused(id: string, paused: boolean): Promise<void> {
  const remote = syncWorkerTransport();
  if (remote) return remote.setSharePaused(id, paused);
  const { sharesMod } = await loadSyncInternals();
  await sharesMod.setSharePaused(id, paused);
}

/** Whether `path` is syncing now: "idle", "syncing-up" or "syncing-down". */
export function pathState(path: string): string {
  const remote = syncWorkerTransport();
  if (remote) return remote.pathState(path);
  return getSyncStatus(path);
}
