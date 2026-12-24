// Folder sync, as a program sees it: the folders this desktop keeps in step
// with other desktops, starting or joining one, pausing, read-only invites,
// offline Blossom relay opt-in, same-account devices, and leaving. A share's
// invite is its capability (whoever holds it can join and read the folder), so
// a program never reads one without asking. The operations over full records
// (secrets included) are sync/internal/shares.ts; the engine and its status
// are sync/internal/. Settings ▸ Sync is the panel over the same calls; Wren's
// Sync is generated from this file. A per-path status watch for TypeScript
// views is sync/watch.ts.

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
import { checkMayGive } from "./files/internal/files-binding.ts";
import { forDesktop } from "./program/internal/calling.ts";
import { checkProgramMay, PermissionError } from "./scripting/internal/permissions.ts";
import { parseSyncJoinParams } from "./sync/invite.ts";
import { syncRoot } from "./sync/internal/folders.ts";
import {
  getSyncStatus,
  statusProp,
  type ShareStatusView,
  type StopAnswer,
} from "./sync/internal/status.ts";
import {
  LET_OUT_LABEL,
  letOutWords,
  listQuestion,
  problemWords,
  questionRules,
  stopWords,
} from "./sync/internal/stop-words.ts";
import type { ShareRecord } from "./sync/internal/shares.ts";

/** One thing the user can say to a `SyncQuestion`. */
export interface SyncAnswer {
  /** What `answer` takes. */
  readonly id: string;
  /** What a button for it says. */
  readonly label: string;
}

/** What a share waits for the user to say before it goes on. */
export interface SyncQuestion {
  /** Which question it is: an answer is one to this and no other. */
  readonly id: string;
  /** What happened, and what did not happen because of it. */
  readonly text: string;
  /** What can be said to it, the harmless answer first. */
  readonly answers: SyncAnswer[];
  /** Whether the folder is not where it was: `moveShare` says where it is. */
  readonly folderMissing: boolean;
}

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
  /** Whether this desktop is on YoreNet; while it is not, the share waits, and goes on by itself. */
  readonly online: boolean;
  /** When it last synced, in milliseconds since 1970, or null. */
  readonly lastSyncAt: number | null;
  /** Whether this desktop started it. */
  readonly isOwner: boolean;
  /** Access role on this desktop: `"read-write"` or `"read-only"`. */
  readonly role: string;
  /** Whether encrypted Blossom offline blob relay is enabled for this share. */
  readonly offlineRelay: boolean;
  /** What it waits for, or null while it goes on by itself. */
  readonly question: SyncQuestion | null;
  /** What is not in step, and why, a sentence each. */
  readonly problems: string[];
}

/** A folder offered by another desktop signed into the same Yore/Nostr account. */
export interface SyncDeviceShare {
  /** The share's room id (what `joinFromDevice` takes). */
  readonly roomId: string;
  /** The folder's name on that device. */
  readonly name: string;
  /** Role offered by that device (`"read-write"` or `"read-only"`). */
  readonly role: string;
  /** Whether this desktop is already syncing that folder. */
  readonly joined: boolean;
}

/** Another desktop discovered under the same Yore/Nostr account. */
export interface SyncDevice {
  /** The remote device's stable identifier. */
  readonly deviceId: string;
  /** The remote device's computer name. */
  readonly hostname: string;
  /** Whether the device is currently online. */
  readonly online: boolean;
  /** Folders synced on that device. */
  readonly shares: SyncDeviceShare[];
  /** Why nothing can be synced from it yet: it needs a newer Yore, or did not prove that it is yours. */
  readonly unproven?: string;
}

/** Who is asking, and where a new share's folder goes. */
export interface SyncOptions {
  /** The folder to keep in step, in no other share (default: a new one in `folder("sync")`). */
  readonly localRoot?: string;
  /** The program asking (the caller supplies it). */
  readonly program?: Program;
}

/** Options for minting an invite link. */
export interface SyncInviteOptions {
  /** When true, mint a read-only invite link (`r=ro`). */
  readonly readOnly?: boolean;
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

/** `work`, done here. The program has been checked by then: the records, and
 *  the folders kept in step from now on, are the service's to read. */
const here = <T>(
  work: (internals: Awaited<ReturnType<typeof loadSyncInternals>>) => Promise<T>,
): Promise<T> => forDesktop(async () => work(await loadSyncInternals()));

/** Whether the program may pair this desktop's folders, and that one. Asked
 *  before anything is handed on: the program does not cross to the main thread,
 *  nor to the process that syncs, and who carries it out cannot ask for it. */
async function checkMayPair({ program, localRoot }: SyncOptions): Promise<void> {
  await checkProgramMay(program, "sync");
  if (localRoot === undefined) return;
  // Says why it refuses one, where the files' judge says only that it does.
  syncRoot(localRoot);
  await checkMayGive(localRoot);
  if (!program) return;
  const { agreesToSync } = await import("./sync/hidden-folder.ts");
  if (!(await agreesToSync(localRoot)))
    throw new PermissionError(`the user does not want ${localRoot} synced`);
}

function questionOf(view: ShareStatusView): SyncQuestion | null {
  if (view.paused) return null;
  const { stopped, letOut } = view;
  if (stopped) {
    const { text, choices } = stopWords(stopped, view.role);
    return {
      id: String(stopped.question),
      text,
      answers: choices.map(({ answer: id, label }) => ({ id, label })),
      folderMissing: stopped.from === undefined && ["gone", "other", "empty"].includes(stopped.why),
    };
  }
  if (!letOut) return null;
  return {
    id: listQuestion(letOut),
    text: letOutWords(letOut),
    answers: [{ id: "agree", label: LET_OUT_LABEL }],
    folderMissing: false,
  };
}

function share(rec: ShareRecord, me: string | undefined, online: boolean): SyncShare {
  const view = statusProp.get().shares.find(({ id }) => id === rec.id);
  return {
    id: rec.id,
    name: rec.name,
    localRoot: rec.localRoot,
    paused: rec.paused === true,
    online,
    lastSyncAt: rec.lastSyncAt,
    isOwner: !!me && rec.creatorPubkey === me,
    role: rec.role === "read-only" ? "read-only" : "read-write",
    offlineRelay: rec.offlineRelay === true,
    question: view ? questionOf(view) : null,
    problems: (view?.problems ?? []).map(problemWords),
  };
}

/** The folders this desktop syncs. */
export async function shares(): Promise<SyncShare[]> {
  const remote = syncWorkerTransport();
  if (remote) return remote.shares();
  return here(async ({ sharesMod, keysMod }) => {
    const me = keysMod.current()?.signingPubkey;
    return (await sharesMod.listShares()).map((rec) => share(rec, me, sharesMod.isOnline()));
  });
}

/**
 * Starts syncing a folder called `name`; share its `invite` with the desktops you want in.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function createShare(name: string, options: SyncOptions = {}): Promise<SyncShare> {
  await checkMayPair(options);
  const remote = syncWorkerTransport();
  if (remote) return remote.createShare(name, options);
  return here(async ({ sharesMod, keysMod }) =>
    share(
      await sharesMod.createShare({
        name,
        ...(options.localRoot ? { localRoot: options.localRoot } : {}),
      }),
      keysMod.current()?.signingPubkey,
      sharesMod.isOnline(),
    ),
  );
}

/**
 * Joins the share `invite` opens (a `sync:join?…` link); joining one this desktop is already in answers that one.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function joinShare(invite: string, options: SyncOptions = {}): Promise<SyncShare> {
  await checkMayPair(options);
  const remote = syncWorkerTransport();
  if (remote) return remote.joinShare(invite, options);
  let params: ReturnType<typeof parseSyncJoinParams> = null;
  try {
    params = parseSyncJoinParams(new URL(invite.trim()));
  } catch {
    params = null;
  }
  if (!params) throw new Error("Sync.joinShare: that is not a sync invite.");
  const { name, secret, hostPubkey, role, writeKey, writePubkey } = params;
  return here(async ({ sharesMod, keysMod }) =>
    share(
      await sharesMod.joinShare({
        ...(name ? { name } : {}),
        secret,
        hostPubkey,
        role,
        writeKey,
        writePubkey,
        ...(options.localRoot ? { localRoot: options.localRoot } : {}),
      }),
      keysMod.current()?.signingPubkey,
      sharesMod.isOnline(),
    ),
  );
}

/**
 * The invite that joins the share `id`: whoever holds it can join and read the folder.
 * Pass `{ readOnly: true }` to mint a read-only invite link.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function invite(id: string, options: SyncInviteOptions = {}): Promise<string> {
  const remote = syncWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "sync");
    return remote.invite(id, options);
  }
  await checkProgramMay(options.program, "sync");
  return here(async ({ sharesMod }) => {
    const rec = await sharesMod.loadShare(id);
    if (!rec) throw new Error(`Sync.invite: no share "${id}".`);
    return sharesMod.inviteUrlFor(rec, options.readOnly ? { role: "read-only" } : {});
  });
}

/**
 * Stops syncing the share `id` here (the folder's files stay).
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function leaveShare(id: string, options: SyncCaller = {}): Promise<void> {
  const remote = syncWorkerTransport();
  if (remote) {
    // The program is checked here: it does not cross to the main thread.
    await checkProgramMay(options.program, "sync");
    return remote.leaveShare(id, options);
  }
  await checkProgramMay(options.program, "sync");
  await here(({ sharesMod }) => sharesMod.leaveShare(id));
}

/** Pauses or resumes syncing the share `id` on this desktop. */
export async function setSharePaused(id: string, paused: boolean): Promise<void> {
  const remote = syncWorkerTransport();
  if (remote) return remote.setSharePaused(id, paused);
  await here(({ sharesMod }) => sharesMod.setSharePaused(id, paused));
}

/**
 * Says to the share `id` what the user answered to its `question`: the ids of the two.
 *
 * An answer to a question that is not asked any more does nothing. A program
 * is asked once whether it may pair this desktop's folders with others.
 */
export async function answer(
  id: string,
  question: string,
  choice: string,
  options: SyncCaller = {},
): Promise<void> {
  await checkProgramMay(options.program, "sync");
  const remote = syncWorkerTransport();
  if (remote) return remote.answer(id, question, choice);
  await here(async () => {
    const engine = await import("./sync/internal/engine.ts");
    const rules = questionRules(question);
    if (rules) {
      if (choice === "agree") await engine.agreeToList(id, rules);
      return;
    }
    const known: readonly string[] = ["delete", "keep", "again"] satisfies StopAnswer[];
    if (!known.includes(choice)) throw new Error(`Sync.answer: "${choice}" is no answer.`);
    await engine.answerStop(id, Number(question), choice as StopAnswer);
  });
}

/**
 * Goes on with the share `id` in `folder`, where its folder was moved to.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function moveShare(
  id: string,
  folder: string,
  options: SyncCaller = {},
): Promise<void> {
  await checkMayPair({ ...options, localRoot: folder });
  const remote = syncWorkerTransport();
  if (remote) return remote.moveShare(id, folder);
  await here(({ sharesMod }) => sharesMod.moveShare(id, folder));
}

/** Enables or disables encrypted Blossom offline blob relay for the share `id`. */
export async function setShareOfflineRelay(id: string, enabled: boolean): Promise<void> {
  const remote = syncWorkerTransport();
  if (remote) return remote.setShareOfflineRelay(id, enabled);
  await here(({ sharesMod }) => sharesMod.setShareOfflineRelay(id, enabled));
}

/** Other online desktops discovered under the same Yore/Nostr account. */
export async function devices(): Promise<SyncDevice[]> {
  const remote = syncWorkerTransport();
  if (remote) return remote.devices();
  const { sharesMod } = await loadSyncInternals();
  return sharesMod.listAccountDevices().map((d) => ({
    deviceId: d.deviceId,
    hostname: d.hostname,
    online: d.online,
    shares: d.shares.map((s) => ({
      roomId: s.roomId,
      name: s.name,
      role: s.role,
      joined: s.joined,
    })),
  }));
}

/**
 * Joins a folder offered by another desktop under the same Yore/Nostr account without pasting an invite link.
 *
 * A program is asked once whether it may pair this desktop's folders with others.
 */
export async function joinFromDevice(
  deviceId: string,
  roomId: string,
  options: SyncOptions = {},
): Promise<SyncShare> {
  await checkMayPair(options);
  const remote = syncWorkerTransport();
  if (remote) return remote.joinFromDevice(deviceId, roomId, options);
  return here(async ({ sharesMod, keysMod }) =>
    share(
      await sharesMod.joinShareFromDevice(
        deviceId,
        roomId,
        options.localRoot ? { localRoot: options.localRoot } : {},
      ),
      keysMod.current()?.signingPubkey,
      sharesMod.isOnline(),
    ),
  );
}

/** Whether `path` is syncing or synced: "idle", "synced", "syncing-up" or "syncing-down". */
export function pathState(path: string): string {
  const remote = syncWorkerTransport();
  if (remote) return remote.pathState(path);
  return getSyncStatus(path);
}
