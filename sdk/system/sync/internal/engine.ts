import { propertyAt } from "../../../std/record.ts";
// Sync engine: local subscribe → chg; remote merge → need/chunk; uploads on need;
// read-only role enforcement; `.syncignore`; same-account peers; idle synced state;
// optional encrypted Blossom offline blob & manifest relay.

import { mayBeOf, nameToUser } from "../../../platform/real-files.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { watch as vfsWatch, type FileWatch, folder } from "../../files.ts";
import {
  mkdir as vfsMkdir,
  moveToTrash,
  rename as vfsRename,
  remove as vfsRemove,
  list,
  readBlob,
  openWrite,
  sightOf,
  stat,
} from "./own-files.ts";
import { isNotAsSeen, notAsSeen, type Sight } from "../../files/internal/sight.ts";
import { throughLink } from "../../files/links.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import { loadOrCreate, current } from "../../identity/internal/keys.ts";
import { isNotOnline } from "../../yorenet/internal/not-online.ts";
import {
  PROTOCOL_VERSION,
  LOCAL_DEBOUNCE_MS,
  DELETION_CONFIRM_MS,
  HASTY_COUNT_MS,
  MANY_DELETIONS,
  MANY_DELETIONS_PART,
  SHORT_LIVED_MS,
  MAX_FILE_BYTES,
  REQ_TIMEOUT_MS,
  ROOM_CHECK_MS,
  STOPPED_RETRY_MAX_MS,
  STOPPED_RETRY_MS,
  newReqId,
  type ShareRole,
  type SyncEntry,
  type NeedPayload,
  type ChunkMeta,
  type ChgPayload,
  type VectorClock,
} from "./protocol.ts";
import {
  decideMerge,
  gcTombstones,
  hastyDeletion,
  including,
  localVersion,
  manyDeleted,
  mergeClocks,
  succeed,
  versionOf,
  type MergeOp,
} from "./merge.ts";
import {
  listedPaths,
  listOnce,
  lookAt,
  lookAtRoot,
  spelledHere,
  wouldFill,
  type Seen,
  type ProblemReason,
  type StopReason,
  unseen,
} from "./disk.ts";
import { libraryRoot } from "./folders.ts";
import { leftExchanged, walkLocalTree } from "./manifest.ts";
import { joinShareRoom, type ShareRoom, type PeerInfo, type UnprovenPeer } from "./lobby.ts";
import {
  listShares,
  loadShare,
  saveShare,
  inviteUrlFor,
  stagingPath,
  type HastyTaken,
  type ShareRecord,
} from "./store.ts";
import { StreamingChunkReceiver, sendFileChunks, verifyBlobHash } from "./transfer.ts";
import * as sign from "./sign.ts";
import {
  basename,
  conflictName,
  isOwnName,
  isUnderRoot,
  joinRoot,
  plainPath,
  relFromRoot,
  sanitizeRelPath,
} from "./paths.ts";
import {
  anyIgnores,
  compileSyncIgnore,
  letOut,
  SYNC_IGNORE_FILE,
  type SyncIgnoreMatcher,
} from "./ignore.ts";
import {
  decryptShareBlob,
  decryptShareManifest,
  encryptShareBlob,
  encryptShareManifest,
  getBlobRelayAdapter,
  type RelayManifestSnapshot,
} from "./blossom-relay.ts";
import * as status from "./status.ts";
import type { ShareStop, StopAnswer, TransferRow } from "./status.ts";
import { getIdentity as getNetFsIdentity } from "../../neighbors/identity.ts";

const RELAY_PEER_PREFIX = "relay:";

/** How long sync waits before it believes or tries something again. */
export const syncTimes = {
  deletionConfirmMs: DELETION_CONFIRM_MS,
  hastyCountMs: HASTY_COUNT_MS,
  shortLivedMs: SHORT_LIVED_MS,
  stoppedRetryMs: STOPPED_RETRY_MS,
  stoppedRetryMaxMs: STOPPED_RETRY_MAX_MS,
  /** How long somebody may take over the next piece of a file. */
  answerMs: REQ_TIMEOUT_MS,
  roomCheckMs: ROOM_CHECK_MS,
};

interface DownloadState {
  receiver: StreamingChunkReceiver;
  stagePath: string;
  row: TransferRow;
  remote: SyncEntry;
  peer: PeerInfo;
  /** When it last got further. */
  at: number;
}

/** Deletions somebody else told of that wait for the user's word. */
interface HeldDeletions {
  question: number;
  from: PeerInfo;
  entries: Map<string, SyncEntry>;
  /** The files the count began with, in the Trash already. */
  trashed: readonly string[];
}

interface Session {
  share: ShareRecord;
  room: ShareRoom;
  unsubVfs: FileWatch;
  debounce: ReturnType<typeof setTimeout> | null;
  downloads: Map<string, DownloadState>;
  uploads: Map<string, TransferRow>;
  peerById: Map<string, PeerInfo>;
  /** In the room, and not proven to be who they say. */
  unproven: UnprovenPeer[];
  /** Of each path, the versions that computers are known to have had
   *  (`hadKey`): they were given them, or told of them themselves. With how many
   *  changes of its own each had made by then: only the ones after can be of
   *  that version. A deletion ends it, of earlier versions too: what is taken
   *  back, or kept, is not what they had. */
  had: Map<string, Map<string, number>>;
  /** Deletions told by a Yore that does not look twice, until they were. */
  hasty: Map<string, { remote: SyncEntry; from: PeerInfo }>;
  hastyTimer: ReturnType<typeof setTimeout> | null;
  /** When a file came here that was made on such a Yore a moment before, by
   *  path, the oldest first. */
  made: Map<string, number>;
  problems: Map<string, ProblemReason>;
  held: HeldDeletions | null;
  /** The second look at files that are not there. */
  confirm: ReturnType<typeof setTimeout> | null;
  /** The next look whether a full disk has room again. */
  roomLook: ReturnType<typeof setTimeout> | null;
  ignore: SyncIgnoreMatcher;
  relayPushPromise: Promise<void> | null;
  resumeDebug: boolean;
  /** One change at a time: what is decided holds until it is done. */
  turn: Promise<void>;
  closed: boolean;
}

interface StoppedShare extends ShareStop {
  /** What the question was about: the folder, and what was not in it. */
  rootId: string | undefined;
  missing: ReadonlySet<string>;
  tries: number;
  retry: ReturnType<typeof setTimeout> | null;
}

const sessions = new Map<string, Session>();
const starting = new Map<string, Promise<void>>();
const configuredShares = new Map<string, ShareRecord>();
const stopped = new Map<string, StoppedShare>();
let nextQuestion = 1;
let hostnameCache = "pc";

function roleOf(share: Pick<ShareRecord, "role">): ShareRole {
  return share.role === "read-only" ? "read-only" : "read-write";
}

function readOnlyUrlOf(share: ShareRecord): string {
  try {
    return inviteUrlFor(share, { role: "read-only" });
  } catch {
    return inviteUrlFor(share);
  }
}

/** The text of the folder's `.syncignore`. Until it is certain that the list
 *  was deleted, the one that was last read is in force. */
async function listHere(share: ShareRecord): Promise<string> {
  const path = joinRoot(share.localRoot, SYNC_IGNORE_FILE);
  const entry = await stat(path);
  if (entry?.type === "file") return (await readBlob(path)).text();
  return shared(share, SYNC_IGNORE_FILE) ? (share.ignoreList ?? "") : "";
}

/** Whether the disk takes names for one that differ in case only. Where no
 *  list is there to ask it by, the lists that are held are read as if it did. */
async function foldsCase(localRoot: string): Promise<boolean> {
  const ids = [SYNC_IGNORE_FILE, SYNC_IGNORE_FILE.toUpperCase()].map(
    async (name) => (await stat(joinRoot(localRoot, name)))?.id,
  );
  const [own, other] = await Promise.all(ids);
  return own === undefined || own === other;
}

/** What is not synced here: by the folder's list, and by the user's own ones
 *  that others' lists took the place of. */
async function loadIgnore(share: ShareRecord): Promise<SyncIgnoreMatcher> {
  let folds = true;
  try {
    share.ignoreList = await listHere(share);
    folds = await foldsCase(share.localRoot);
  } catch (error) {
    console.warn("[folder-sync] cannot read the list of what is not synced:", error);
    // Nobody knows what it keeps back.
    if (share.ignoreList === undefined)
      return { ruleCount: 0, isIgnored: (rel) => rel !== SYNC_IGNORE_FILE };
  }
  const now = share.ignoreList ?? "";
  const held = (share.heldLists ?? []).filter((each) => letOut(each, now).length);
  if (held.length) share.heldLists = held;
  else delete share.heldLists;
  // Read without regard to case an exception lets out more too, so what either
  // reading ignores is.
  return anyIgnores(
    [now, ...held].flatMap((each) =>
      (folds ? [true, false] : [false]).map((folded) => compileSyncIgnore(each, folded)),
    ),
  );
}

/** Keeps `list` in force beside `next`, which takes its place and was not
 *  written here, as far as that ignores less. */
function holdList(share: ShareRecord, list: string, next: string): void {
  // From a folder that is only read nothing goes out.
  if (roleOf(share) === "read-only" || !letOut(list, next).length) return;
  share.heldLists = [...new Set([...(share.heldLists ?? []), list])];
}

/** The rules the user has not given up, and that the folder's list lacks. */
function letOutOf(share: ShareRecord): string[] {
  const rules = (share.heldLists ?? []).flatMap((held) => letOut(held, share.ignoreList ?? ""));
  return [...new Set(rules)];
}

/** Reads the folder's list anew and takes what it no longer ignores. */
async function takeList(session: Session): Promise<void> {
  session.ignore = await loadIgnore(session.share);
  later(session, () => takeLocalChanges(session, null));
}

/** Whether `rel` is in the share, and not as deleted. */
function shared(share: ShareRecord, rel: string): boolean {
  const noted = propertyAt(share.synced, rel);
  return !!noted && !noted.deleted;
}

/** Runs `change` once the changes before it are done; not at all once the
 *  session is over. */
function inTurn<T>(session: Session, change: () => Promise<T>): Promise<T | undefined> {
  const run = session.turn.then(() => (session.closed ? undefined : change()));
  session.turn = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** `inTurn` for a change nobody waits for. */
function later(session: Session, change: () => Promise<unknown>): void {
  inTurn(session, change).catch((error: unknown) => {
    console.warn("[folder-sync] change failed", session.share.localRoot, error);
  });
}

/** A timer that does not keep a program without windows alive. */
function timer(run: () => void, ms: number): ReturnType<typeof setTimeout> {
  const handle = setTimeout(run, ms);
  if (typeof handle === "object") (handle as { unref?: () => void }).unref?.();
  return handle;
}

function clearSyncedPathsIfBound(shareId?: string): void {
  const clear = (status as { clearSyncedPaths?: (id?: string) => void }).clearSyncedPaths;
  if (typeof clear === "function") clear(shareId);
}

async function refreshHostname() {
  try {
    const id = await getNetFsIdentity();
    if (id.hostname) hostnameCache = id.hostname;
  } catch {
    const sn = current()?.screenName;
    if (sn) hostnameCache = sn;
  }
}

function transfersSnapshot(): TransferRow[] {
  const rows: TransferRow[] = [];
  for (const s of sessions.values()) {
    rows.push(...s.uploads.values());
    for (const d of s.downloads.values()) rows.push(d.row);
  }
  return rows;
}

function publishTransfers() {
  status.setTransfers(transfersSnapshot());
}

function publishSyncedPaths(session: Session) {
  if (typeof status.setSyncedPaths !== "function") return;
  const { share, ignore } = session;
  if (share.paused) {
    clearSyncedPathsIfBound(share.id);
    return;
  }
  const absPaths: string[] = [];
  for (const [rel, ent] of Object.entries(share.synced)) {
    if (ent.deleted) continue;
    if (ignore.isIgnored(rel, ent.type === "folder")) continue;
    try {
      absPaths.push(joinRoot(share.localRoot, rel));
    } catch {
      /* ignore malformed path */
    }
  }
  if (share.lastSyncAt !== null || absPaths.length > 0) {
    absPaths.push(share.localRoot);
  }
  status.setSyncedPaths(share.id, absPaths);
}

function shareViewFor(share: ShareRecord, session?: Session) {
  const rules = letOutOf(share);
  return {
    id: share.id,
    name: share.name,
    localRoot: share.localRoot,
    inviteUrl: inviteUrlFor(share),
    readOnlyInviteUrl: readOnlyUrlOf(share),
    role: roleOf(share),
    peers: session
      ? [...session.peerById.values()].map((p) => ({
          pubkey: p.pubkey,
          hostname: p.hostname,
          online: true,
          peerId: p.peerId,
          role: p.role,
          ...(p.deviceId ? { deviceId: p.deviceId } : {}),
          ...(p.sameAccount ? { sameAccount: true } : {}),
        }))
      : [],
    unproven: session?.unproven.map(({ hostname, why }) => ({ hostname, why })) ?? [],
    lastSyncAt: share.lastSyncAt,
    paused: !!share.paused,
    offlineRelay: !!share.offlineRelay,
    ignoreRuleCount: session?.ignore.ruleCount ?? 0,
    ...stopView(share, session),
    ...(rules.length ? { letOut: rules } : {}),
    problems: [...(session?.problems ?? [])].map(([path, why]) => ({ path, why })),
  };
}

function stopView(share: ShareRecord, session?: Session): { stopped?: ShareStop } {
  const stop = stopped.get(share.id);
  if (stop) {
    const { question, why, files, folders, known } = stop;
    return { stopped: { question, why, files, folders, known } };
  }
  if (!session?.held) return {};
  const trashed = session.held.trashed.filter((path) => isGone(share, path)).length;
  return {
    stopped: {
      question: session.held.question,
      why: "many",
      files: [...session.held.entries.values()].filter((e) => e.type === "file").length,
      known: liveFiles(share, session.ignore),
      from: session.held.from.hostname,
      ...(trashed ? { trashed } : {}),
    },
  };
}

/** Whether a file that went to the Trash has not come back. The mark of its
 *  deletion says nothing: it is cleared away as soon as everybody has it. */
const isGone = (share: ShareRecord, path: string): boolean => !shared(share, path);

/** How many files the share is known to hold. */
function liveFiles(share: ShareRecord, ignore: SyncIgnoreMatcher): number {
  return Object.values(share.synced).filter(
    (entry) => entry.type === "file" && !entry.deleted && !ignore.isIgnored(entry.path, false),
  ).length;
}

/** How many versions of a file can stand beside it, by computer. */
const COPIES_MAX = 100;

const DELETION_LIMITS = { many: MANY_DELETIONS, part: MANY_DELETIONS_PART };

function publishShares() {
  const byId = new Map<string, ReturnType<typeof shareViewFor>>();
  for (const rec of configuredShares.values()) {
    const live = sessions.get(rec.id);
    byId.set(rec.id, shareViewFor(live ? live.share : rec, live));
  }
  for (const s of sessions.values()) {
    if (!byId.has(s.share.id)) {
      byId.set(s.share.id, shareViewFor(s.share, s));
    }
  }
  const shares = [...byId.values()];
  status.setShares(shares);
  status.setEnabled(shares.length > 0);
}

export async function refreshPublishedShares(): Promise<void> {
  const shares = await listShares();
  configuredShares.clear();
  for (const rec of shares) configuredShares.set(rec.id, rec);
  publishShares();
}

async function persist(share: ShareRecord) {
  configuredShares.set(share.id, share);
  await saveShare(share);
}

function bumpSeq(share: ShareRecord): number {
  share.localSeq = (share.localSeq || 0) + 1;
  const id = current()?.signingPubkey;
  if (id) share.vectorClock[id] = share.localSeq;
  return share.localSeq;
}

function peerClockKey(pubkey: string, deviceId?: string): string {
  const self = current()?.signingPubkey;
  if (self && pubkey === self && deviceId) {
    return `${pubkey}:${deviceId}`;
  }
  return pubkey;
}

const computer = ({ pubkey, deviceId }: PeerInfo): string => peerClockKey(pubkey, deviceId);

function recordPeerClock(
  share: ShareRecord,
  pubkey: string,
  clock: VectorClock | undefined,
  deviceId?: string,
): boolean {
  if (!pubkey || !clock) return false;
  const self = current()?.signingPubkey;
  if (self && pubkey === self && !deviceId) return false;
  const key = peerClockKey(pubkey, deviceId);
  const peerClocks = (share.peerClocks ??= {});
  const prev = propertyAt(peerClocks, key) || {};
  const merged = mergeClocks(prev, clock);
  let changed = !propertyAt(peerClocks, key);
  if (!changed) {
    for (const [k, v] of Object.entries(merged)) {
      if ((propertyAt(prev, k) ?? 0) !== v) {
        changed = true;
        break;
      }
    }
  }
  if (changed) peerClocks[key] = merged;
  return changed;
}

function knownRemotePeersFor(share: ShareRecord, peers?: Iterable<PeerInfo>): Set<string> {
  const out = new Set<string>();
  if (share.peerClocks) {
    for (const pubkey of Object.keys(share.peerClocks)) out.add(pubkey);
  }
  for (const pubkey of Object.keys(share.vectorClock)) out.add(pubkey);
  if (share.creatorPubkey) out.add(share.creatorPubkey);
  if (peers) {
    for (const p of peers) {
      if (p.pubkey) out.add(peerClockKey(p.pubkey, p.deviceId));
    }
  }
  const self = current()?.signingPubkey;
  if (self) out.delete(self);
  return out;
}

function runTombstoneGcOnShare(
  share: ShareRecord,
  opts?: {
    peers?: Iterable<PeerInfo>;
    now?: number;
  },
): string[] {
  const res = gcTombstones({
    synced: share.synced,
    peerClocks: share.peerClocks || {},
    knownPeers: knownRemotePeersFor(share, opts?.peers),
    selfPubkey: current()?.signingPubkey,
    now: opts?.now ?? Date.now(),
  });
  if (res.removed.length > 0) {
    share.synced = res.synced;
  }
  return res.removed;
}

async function ensureParentDirs(absFile: string): Promise<void> {
  const home = folder("home");
  const parts = absFile.split("/").filter(Boolean);
  parts.pop();
  let cur = "";
  for (const p of parts) {
    cur += "/" + p;
    // The home folder and its ancestors are the filesystem's own.
    if (cur === home || home.startsWith(cur + "/")) continue;
    // (Where a link leads to a folder that is not there, that one is made.)
    if ((await stat(cur).catch(() => null))?.type !== "folder") await vfsMkdir(cur);
  }
}

/** Puts a file or, without bytes, a folder where `sight` saw what there was, in
 *  one step: whoever looks sees the file as it was or as it came, never a part
 *  of it. (On a disk, a file beside it that takes its name; in Yore's own files,
 *  one transaction, which also keeps the file's versions.) */
async function put(root: string, rel: string, sight: Sight, blob: Blob | null): Promise<void> {
  const place = sight.hasFolder ? sight : await withFolders(root, rel);
  return blob ? place.write(blob) : place.mkdir();
}

/** Makes the folders that `rel` is in, one in the other. */
async function withFolders(root: string, rel: string): Promise<Sight> {
  const names = rel.split("/");
  for (let depth = 1; depth < names.length; depth++) {
    const path = joinRoot(root, names.slice(0, depth).join("/"));
    const folder = await sightOf(path);
    // (What a link leads to is not in the share.)
    if (folder.item?.isLink) throw notAsSeen(path);
    if (!folder.item) await folder.mkdir();
  }
  const place = await sightOf(joinRoot(root, rel));
  if (place.item) throw notAsSeen(rel);
  return place;
}

/** How often it is decided anew what comes of a file that others changed while
 *  it was to be replaced or deleted. */
const TURNS_MAX = 5;

async function cleanupStaging(stagePath: string): Promise<void> {
  try {
    await vfsRemove(stagePath);
    return;
  } catch {
    /* fallback */
  }
  try {
    await moveToTrash(stagePath);
  } catch {
    /* gone */
  }
}

/** Whether `path` waits for the user's word, or is in a folder that cannot be
 *  looked into. */
function heldBack(session: Session, path: string): boolean {
  if (session.held?.entries.has(path)) return true;
  for (const [folder, why] of session.problems)
    if (unseen(why) && (folder === "" || path.startsWith(folder + "/"))) return true;
  return false;
}

/** Whether nobody can be told of `path` now: what it holds is not known. */
function blocked(session: Session, path: string): boolean {
  const why = session.problems.get(path);
  return why === "large" || (!!why && unseen(why)) || heldBack(session, path);
}

function me(): string {
  return current()?.signingPubkey ?? "";
}

const hadKey = (peer: PeerInfo, { hash }: Pick<SyncEntry, "hash">) => `${computer(peer)} ${hash}`;

/** What this desktop has at `rel`; null when the disk does not say. */
async function versionHere(
  session: Session,
  rel: string,
): Promise<{ look: Seen; ours: SyncEntry | null } | null> {
  const look = await lookAt(session.share.localRoot, rel);
  if (look.at === "unknown") {
    if (look.error) console.warn("[folder-sync] cannot look at", rel, look.error);
    session.problems.set(rel, look.why);
    return null;
  }
  // Of a folder this says that it is there, not that it can be looked into.
  const was = session.problems.get(rel);
  if (was && (unseen(was) || was === "large") && !(look.at === "there" && look.type === "folder"))
    session.problems.delete(rel);
  const noted = propertyAt(session.share.synced, rel) ?? null;
  // A read-only desktop mirrors: what was deleted there comes back.
  if (look.at === "gone" && roleOf(session.share) === "read-only")
    return { look, ours: noted?.deleted ? noted : null };
  return { look, ours: localVersion(rel, noted, look, me(), Date.now()) };
}

/** `versionHere` for a path others name. Where it is another spelling of a
 *  file here that they were not told of, it is not theirs to change. */
async function versionNamed(session: Session, rel: string): ReturnType<typeof versionHere> {
  const { share, problems } = session;
  const known = (path: string) => shared(share, path);
  let here: string | null;
  try {
    here = await spelledHere(share.localRoot, rel, known);
  } catch (error) {
    console.warn("[folder-sync] cannot look at", rel, error);
    problems.set(rel, "unreadable");
    return null;
  }
  // The list of what is not synced is replaced under its own name only, where
  // the rules it had stay in force.
  if (here !== null && (!known(here) || here === SYNC_IGNORE_FILE)) {
    problems.set(rel, "spelling");
    return null;
  }
  if (problems.get(rel) === "spelling") problems.delete(rel);
  return versionHere(session, rel);
}

function decide(
  session: Session,
  ours: SyncEntry | null,
  remote: SyncEntry,
  peer: PeerInfo,
): MergeOp {
  const had = ours ? session.had.get(ours.path)?.get(hadKey(peer, ours)) : undefined;
  const op = decideMerge({
    ours,
    remote,
    hadOurs: had !== undefined && remote.peer === peer.pubkey && remote.seq > had,
    localRole: roleOf(session.share),
    remoteRole: peer.role === "read-only" ? "read-only" : "read-write",
  });
  if (session.resumeDebug)
    console.debug("[sync-resume] remote merge", { path: remote.path, op, ours, remote });
  // What a peer tells of, it has.
  if (ours && !remote.deleted && versionOf(ours) === versionOf(remote))
    noteHad(session, peer, ours);
  return op;
}

function noteHad(session: Session, peer: PeerInfo, entry: Pick<SyncEntry, "path" | "hash">): void {
  const of = session.had.get(entry.path) ?? new Map<string, number>();
  session.had.set(entry.path, of);
  const key = hadKey(peer, entry);
  if (!of.has(key)) of.set(key, propertyAt(peer.vectorClock, peer.pubkey) ?? 0);
}

/** Notes a file that is as new as it is here: the name was free, or of one that
 *  came and went like it. What was there before is no less old for being
 *  written anew. */
function noteMade({ made }: Session, remote: SyncEntry, ours: SyncEntry | null): void {
  const now = Date.now();
  const since = now - syncTimes.shortLivedMs;
  for (const [path, at] of made) {
    if (at > since) break;
    made.delete(path);
  }
  if (remote.type !== "file" || remote.deleted || remote.rev !== undefined) return;
  if (remote.mtime <= since || (ours && !(ours.deleted && made.has(remote.path)))) return;
  made.delete(remote.path);
  made.set(remote.path, now);
}

/** Notes that this desktop now has what `remote` says. */
function adopt(session: Session, remote: SyncEntry, ours: SyncEntry | null): void {
  const { share } = session;
  noteMade(session, remote, ours);
  if (remote.deleted) session.had.delete(remote.path);
  const same = ours !== null && versionOf(ours) === versionOf(remote);
  const rev = Math.max(remote.rev ?? 0, same ? (ours.rev ?? 0) : 0);
  const blobRef = remote.blobRef ?? (same ? ours.blobRef : undefined);
  share.synced[remote.path] = including(
    {
      ...remote,
      ...(rev ? { rev } : {}),
      ...(blobRef ? { blobRef } : {}),
      ...(remote.deleted ? { deletedAt: remote.deletedAt ?? Date.now() } : {}),
    },
    ours,
  );
  share.vectorClock = mergeClocks(share.vectorClock, { [remote.peer]: remote.seq });
  const was = session.problems.get(remote.path);
  if (was === "trash" || was === "write" || was === "full") session.problems.delete(remote.path);
}

/** Notes `entry` as made here, to be told. */
function noteOwn(session: Pick<Session, "share">, entry: SyncEntry): SyncEntry {
  const own = { ...entry, peer: me(), seq: bumpSeq(session.share) };
  session.share.synced[entry.path] = own;
  delete session.share.missing?.[entry.path];
  return own;
}

/** `ours` as the version everybody shall have, in full knowledge of `remote`. */
function insist(ours: SyncEntry, remote: SyncEntry): SyncEntry {
  const { blobRef: _, ...rest } = including(ours, remote);
  return { ...rest, rev: Math.max(ours.rev ?? 1, remote.rev ?? 1) + 1 };
}

/** `ours` stays, whatever `remote`, its deletion, says: also when it says so
 *  again. */
function keep(session: Session, ours: SyncEntry, remote: SyncEntry): SyncEntry {
  session.had.delete(ours.path);
  return noteOwn(session, insist(ours, remote));
}

/** Whether the share's folder is still the one it was; else the share stops. */
async function rootHolds(session: Session): Promise<boolean> {
  const { share } = session;
  const look = await lookAtRoot(share.localRoot);
  if ("stopped" in look) await stopShare(share, look.stopped);
  else if (look.id !== share.rootId) await stopShare(share, "other");
  else return true;
  return false;
}

/** Takes what a peer says of the folder. */
async function applyRemoteEntries(
  session: Session,
  entries: readonly SyncEntry[],
  peer: PeerInfo,
): Promise<void> {
  const { share } = session;
  if (share.paused || peer.role === "read-only") return;
  if (!(await rootHolds(session))) return;
  const { held } = session;
  if (held && computer(held.from) === computer(peer)) {
    // Who had deleted them has them again: there is less to ask, or nothing.
    const { size } = held.entries;
    for (const { path, deleted } of entries) if (!deleted) held.entries.delete(path);
    if (!held.entries.size) session.held = null;
    if (held.entries.size < size) publishShares();
  }
  const taken = entries.filter(
    (entry) =>
      sanitizeRelPath(entry.path) === entry.path &&
      !isOwnName(entry.path) &&
      !session.ignore.isIgnored(entry.path, entry.type === "folder") &&
      !heldBack(session, entry.path),
  );
  const told: SyncEntry[] = [];
  const live = taken
    .filter((entry) => !entry.deleted)
    .sort((a, b) =>
      a.type === b.type ? a.path.length - b.path.length : a.type === "folder" ? -1 : 1,
    );
  for (const remote of live) {
    session.hasty.delete(remote.path);
    try {
      told.push(...(await applyRemoteEntry(session, remote, peer)));
    } catch (error) {
      console.warn("[folder-sync] could not take", remote.path, error);
    }
  }
  told.push(
    ...(await applyRemoteDeletions(
      session,
      taken.filter((entry) => entry.deleted),
      peer,
    )),
  );
  await persist(share);
  publishSyncedPaths(session);
  await announce(session, told);
}

async function applyRemoteEntry(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
): Promise<SyncEntry[]> {
  const here = await versionNamed(session, remote.path);
  if (!here) return [];
  const op = decide(session, here.ours, remote, peer);
  if (op.op === "noop" && op.adopt) adopt(session, remote, here.ours);
  if (op.op !== "download" && op.op !== "conflict") return [];
  // A folder has no bytes to wait for.
  if (remote.type === "folder") return settle(session, remote, peer, null);
  if (remote.size > MAX_FILE_BYTES) {
    session.problems.set(remote.path, "large");
    return [];
  }
  if (await wouldFill(diskFolders(session.share), remote.size)) {
    session.problems.set(remote.path, "full");
    waitForRoom(session);
    return [];
  }
  if (session.problems.get(remote.path) === "full") session.problems.delete(remote.path);
  if (peer.peerId.startsWith(RELAY_PEER_PREFIX))
    return downloadFromOfflineRelay(session, remote, peer);
  return requestDownload(session, remote, peer);
}

/** Where what comes is put together, and where it goes. */
const diskFolders = (share: ShareRecord) => [libraryRoot(), share.localRoot];

/** Asks for what did not come once the disk has room for any file. */
function waitForRoom(session: Session): void {
  session.roomLook ??= timer(() => {
    session.roomLook = null;
    later(session, async () => {
      if (await wouldFill(diskFolders(session.share), MAX_FILE_BYTES)) {
        waitForRoom(session);
        return;
      }
      for (const [path, why] of session.problems) if (why === "full") session.problems.delete(path);
      publishShares();
      askManifests(session);
    });
  }, syncTimes.roomCheckMs);
}

/** Puts what came in its place, by what is there now: between the asking and
 *  the coming the file may have changed, and it may until it is replaced.
 *  Returns what others have to hear. */
async function settle(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
  blob: Blob | null,
): Promise<SyncEntry[]> {
  const told: SyncEntry[] = [];
  for (let turn = 1; ; turn++) {
    const here = await versionNamed(session, remote.path);
    if (!here) return told;
    try {
      await settleSeen(session, { ...here, remote, peer, blob }, told);
      return told;
    } catch (error) {
      if (isNotAsSeen(error) && turn < TURNS_MAX) continue;
      console.warn("[folder-sync] could not write", remote.path, error);
      session.problems.set(remote.path, "write");
      if (told.length) {
        await persist(session.share);
        await announce(session, told);
      }
      throw error;
    }
  }
}

/** What came, and what there was when it was looked at. */
interface Arrival {
  readonly look: Seen;
  readonly ours: SyncEntry | null;
  readonly remote: SyncEntry;
  readonly peer: PeerInfo;
  /** Null: a folder. */
  readonly blob: Blob | null;
}

async function settleSeen(session: Session, came: Arrival, told: SyncEntry[]): Promise<void> {
  const { share } = session;
  const { look, ours, remote, blob } = came;
  const op = decide(session, ours, remote, came.peer);
  if (op.op === "noop" && op.adopt) adopt(session, remote, ours);
  if (op.op !== "download" && op.op !== "conflict") return;
  if (remote.path === SYNC_IGNORE_FILE && (op.op === "download" || op.remoteWins)) {
    holdList(share, await listHere(share), blob ? await blob.text() : "");
    await persist(share);
  }
  if (op.op === "conflict") {
    if (ours) await keepBoth(session, { ...came, ours }, op.remoteWins, told);
    return;
  }
  await put(share.localRoot, remote.path, look.sight, blob);
  adopt(session, remote, ours);
}

/** Both versions stay: one keeps the name, the other gets the name of the
 *  desktop it was made on. */
async function keepBoth(
  session: Session,
  { look, ours, remote, peer, blob }: Arrival & { readonly ours: SyncEntry },
  remoteWins: boolean,
  told: SyncEntry[],
): Promise<void> {
  const { share } = session;
  const root = share.localRoot;
  const loser = remoteWins ? ours : remote;
  const copy = await copyName(root, loser, remoteWins ? hostnameCache : peer.hostname);
  const tells = roleOf(share) !== "read-only";
  const noteCopy = () => {
    status.addConflict({
      shareId: share.id,
      path: copy.path,
      absPath: joinRoot(root, copy.path),
      at: Date.now(),
      peerHostname: peer.hostname,
    });
    if (!tells) return;
    const { type, hash, size, mtime, peer: maker, seq } = loser;
    const entry = succeed(null, { path: copy.path, type, hash, size, mtime, peer: maker, seq });
    told.push(noteOwn(session, entry));
  };
  if (!remoteWins) {
    if (copy.free) {
      if (blob) await put(root, copy.path, copy.free, blob);
      noteCopy();
    }
    if (tells) told.push(noteOwn(session, insist(ours, remote)));
    return;
  }
  if (copy.free) {
    const { left, there } = await look.sight.rename(basename(copy.path));
    try {
      await put(root, remote.path, left, blob);
    } catch (error) {
      const isBack = await there.rename(basename(remote.path)).then(
        () => true,
        () => false,
      );
      // Something has its name by now.
      if (!isBack) noteCopy();
      throw error;
    }
    noteCopy();
  } else if (blob) await put(root, remote.path, look.sight, blob);
  else {
    // A folder replaces no file: that one goes, as its copy is there.
    await look.sight.moveToTrash(new Map());
    await put(root, remote.path, await sightOf(joinRoot(root, remote.path)), null);
  }
  adopt(session, remote, ours);
}

/** Where the version `entry`, made on `host`, goes beside the one that has its
 *  name; `free` is null when it is there already. Never over another file: when
 *  no place is known to be free, the file stays as it is and is named. */
async function copyName(
  localRoot: string,
  entry: SyncEntry,
  host: string,
): Promise<{ path: string; free: Sight | null }> {
  const name = basename(entry.path);
  const parent = entry.path.slice(0, entry.path.length - name.length);
  for (let n = 1; n <= COPIES_MAX; n++) {
    const path = parent + conflictName(name, host, n);
    const look = await lookAt(localRoot, path);
    if (look.at === "gone") return { path, free: look.sight };
    // (A link or a file too large to be sent has that name: neither is this one.)
    if (look.at === "unknown" && look.why !== "unreadable") continue;
    if (look.at === "unknown") throw new Error(`cannot look at ${path}: ${look.why}`);
    if (versionOf(look) === versionOf(entry)) return { path, free: null };
  }
  throw new Error(`no free name beside ${entry.path}`);
}

/** The paths of the files that `left` can have been exchanged for: the one that
 *  its name says, or, where that has only the end of a long one, each beside it
 *  that is there or was in step. */
async function exchangedFor(share: ShareRecord, left: string): Promise<string[]> {
  const name = basename(left);
  const folder = left.slice(0, left.length - name.length);
  const around = folder ? joinRoot(share.localRoot, folder.slice(0, -1)) : share.localRoot;
  const listed = (await list(around, { hidden: true })).map((entry) => folder + String(entry.name));
  const paths = [...new Set([...listed, ...Object.keys(share.synced)])].filter((path) => {
    const its = basename(path);
    return path === folder + its && !isOwnName(path) && mayBeOf(name, its);
  });
  return paths.length ? paths : [folder + nameToUser(name)];
}

/** Gives what Yore was stopped with a name that the user sees: a file that was
 *  exchanged for one that came, and may be a save from that very moment. One
 *  that is known, the version that was in step or a second copy of what is
 *  there, is deleted. */
async function showLeft(share: ShareRecord, ignore: SyncIgnoreMatcher): Promise<void> {
  const root = share.localRoot;
  for (const left of await leftExchanged(root, ignore)) {
    try {
      const paths = await exchangedFor(share, left);
      const at = joinRoot(root, left);
      const look = await lookAt(root, left);
      const its = look.at === "there" ? look : { hash: "", size: 0, mtime: 0, sight: null };
      // (One too large to be sent is known by nothing, and stays.)
      if (look.at === "gone" || (look.at === "unknown" && look.why !== "large")) continue;
      const { hash, size, mtime } = its;
      // (With several of one end it goes beside the first.)
      const path = paths[0] ?? left;
      const entry: SyncEntry = { path, type: "file", hash, size, mtime, peer: me(), seq: 0 };
      let isKnown = false;
      for (const each of paths) {
        const there = await lookAt(root, each);
        const known = [propertyAt(share.synced, each), there.at === "there" ? there : null];
        isKnown ||= known.some((one) => one && versionOf(one) === versionOf(entry));
      }
      const copy = isKnown ? null : await copyName(root, entry, hostnameCache);
      if (!copy?.free) {
        await vfsRemove(at);
        continue;
      }
      await (its.sight ?? (await sightOf(at))).rename(basename(copy.path));
      status.addConflict({
        shareId: share.id,
        path: copy.path,
        absPath: joinRoot(root, copy.path),
        at: Date.now(),
        peerHostname: hostnameCache,
      });
    } catch (error) {
      console.warn("[folder-sync] stays as it was left:", left, error);
    }
  }
}

/** A file or folder that goes to the Trash, as it was when that was decided. */
interface Going {
  readonly remote: SyncEntry;
  readonly ours: SyncEntry;
  readonly look: Seen;
  /** Who deleted it. */
  readonly from: PeerInfo;
}

/** Takes the deletion `remote` as far as it needs no Trash, adding what others
 *  have to hear to `told`; else returns what has to go there. */
async function takeDeletion(
  session: Session,
  remote: SyncEntry,
  from: PeerInfo,
  told: SyncEntry[],
): Promise<Going | null> {
  const here = await versionNamed(session, remote.path);
  if (!here?.ours) return null;
  const { look, ours } = here;
  const op = decide(session, ours, remote, from);
  if (op.op === "noop" && op.adopt) adopt(session, remote, ours);
  if (op.op === "keep") told.push(keep(session, ours, remote));
  return op.op === "delete-local" ? { remote, ours, look, from } : null;
}

/** Takes the deletions a peer told of. */
async function applyRemoteDeletions(
  session: Session,
  deletions: readonly SyncEntry[],
  peer: PeerInfo,
): Promise<SyncEntry[]> {
  const told: SyncEntry[] = [];
  const going: Going[] = [];
  for (const remote of deletions) {
    const each = await takeDeletion(session, remote, peer, told);
    if (!each) continue;
    if (hastyDeletion(remote)) session.hasty.set(remote.path, { remote, from: peer });
    else going.push(each);
  }
  // A Yore that asks before it tells of many deletions says what it deleted.
  // From one that does not, a drive that is not there looks like this too,
  // and comes little by little: they wait until it has said all.
  if (session.hasty.size) {
    if (session.hastyTimer) clearTimeout(session.hastyTimer);
    session.hastyTimer = timer(() => {
      later(session, () => takeHastyDeletions(session));
    }, syncTimes.deletionConfirmMs);
  }
  told.push(...(await trashAll(session, going)));
  return told;
}

/** Notes the files of `gone` that are lost here, beside what `recent` says: one
 *  that goes on under another name, or has its like, is not, nor is one that
 *  was only made for a moment. */
function noteHastyTaken(
  { share, made }: Session,
  recent: Readonly<Record<string, HastyTaken>>,
  gone: readonly { ours: SyncEntry; from: PeerInfo }[],
): void {
  const here = new Set<string>();
  for (const { type, hash, deleted } of Object.values(share.synced))
    if (type === "file" && !deleted) here.add(hash);
  const at = Date.now();
  const since = at - syncTimes.shortLivedMs;
  const taken = new Map(Object.entries(recent));
  for (const { ours, from } of gone)
    if (ours.type === "file" && !here.has(ours.hash) && !((made.get(ours.path) ?? 0) > since))
      taken.set(ours.path, { from: computer(from), at });
  if (taken.size) share.hastyTaken = Object.fromEntries(taken);
  else delete share.hastyTaken;
}

/** Takes the deletions that waited, or asks the user when they are many: with
 *  what the same computers had deleted here a while ago and is still gone, which
 *  nobody was asked about. */
async function takeHastyDeletions(session: Session): Promise<void> {
  if (!(await rootHolds(session))) return;
  const { share } = session;
  const going: Going[] = [];
  let told: SyncEntry[] = [];
  for (const { remote, from } of session.hasty.values()) {
    const { look, ours = null } = (await versionHere(session, remote.path)) ?? {};
    // What was changed here while they waited stays, and is told already.
    if (look && ours && decide(session, ours, remote, from).op === "delete-local")
      going.push({ remote, ours, look, from });
  }
  session.hasty.clear();
  const files = going.filter(({ ours }) => ours.type === "file").length;
  const since = Date.now() - syncTimes.hastyCountMs;
  const recent = Object.fromEntries(
    Object.entries(share.hastyTaken ?? {}).filter(
      ([path, { at }]) => at > since && isGone(share, path),
    ),
  );
  const by = new Set(going.map(({ from }) => computer(from)));
  const before = Object.keys(recent).filter((path) => by.has(recent[path]?.from ?? ""));
  const known = liveFiles(share, session.ignore) + before.length;
  const first = going[0];
  if (
    first &&
    (session.held || (files > 0 && manyDeleted(files + before.length, known, DELETION_LIMITS)))
  ) {
    const entries = new Map(session.held?.entries);
    for (const { remote } of going) entries.set(remote.path, remote);
    session.held = {
      question: nextQuestion++,
      from: session.held?.from ?? first.from,
      entries,
      trashed: session.held?.trashed ?? before,
    };
  } else {
    told = await trashAll(session, going);
    noteHastyTaken(session, recent, going);
    await persist(share);
    publishSyncedPaths(session);
  }
  publishShares();
  await announce(session, told);
}

/** Where a file that is deleted under `rel` goes on under a name that differs
 *  only in how it is written, on a disk that takes both for one: null when it
 *  does not. */
async function writtenOtherwise(session: Session, rel: string): Promise<string | null> {
  const { share } = session;
  const other = Object.values(share.synced).find(
    (entry) => !entry.deleted && entry.path !== rel && plainPath(entry.path) === plainPath(rel),
  );
  if (!other) return null;
  const [a, b] = await Promise.all(
    [rel, other.path].map((path) => stat(joinRoot(share.localRoot, path))),
  );
  return a?.id !== undefined && a.id === b?.id ? other.path : null;
}

/** Puts what was deleted elsewhere in the Trash. What was changed here until
 *  then is looked at again, and stays; returns what others have to hear. */
async function trashAll(session: Session, deletions: readonly Going[]): Promise<SyncEntry[]> {
  const told: SyncEntry[] = [];
  let going = deletions;
  for (let turn = 1; going.length; turn++) {
    const changed = await trashSeen(session, going);
    const next: Going[] = [];
    for (const { remote, from } of changed) {
      const each = await takeDeletion(session, remote, from, told);
      if (!each) continue;
      if (turn < TURNS_MAX) next.push(each);
      else session.problems.set(remote.path, "trash");
    }
    going = next;
  }
  return told;
}

/** Puts `deletions` in the Trash: a folder as a whole when all that is in it
 *  goes, else only what goes. Returns those that were not as they were seen. */
async function trashSeen(session: Session, deletions: readonly Going[]): Promise<Going[]> {
  const changed: Going[] = [];
  const root = session.share.localRoot;
  const going = new Map(deletions.map((each) => [each.remote.path, each]));
  const byLength = [...going.keys()].sort((a, b) => a.length - b.length);
  const seenAt = (rel: string) => going.get(rel)?.look.sight;
  const seenIn = (rel: string, inside: readonly string[]) =>
    new Map(
      inside.flatMap((path) => {
        const sight = seenAt(path);
        return sight ? [[path.slice(rel.length + 1), sight] as const] : [];
      }),
    );
  const trash = async (rel: string, inside: readonly string[]) => {
    try {
      if (rel === SYNC_IGNORE_FILE) {
        holdList(session.share, await listHere(session.share), "");
        await persist(session.share);
      }
      const other = await writtenOtherwise(session, rel);
      if (other) await vfsRename(joinRoot(root, rel), joinRoot(root, other)).catch(() => {});
      // (It may be gone here, too, by an earlier deletion.)
      else if (seenAt(rel)?.item) await seenAt(rel)?.moveToTrash(seenIn(rel, inside));
    } catch (error) {
      const isChanged = isNotAsSeen(error);
      if (!isChanged) {
        console.warn("[folder-sync] the Trash did not take", rel, error);
        session.problems.set(rel, "trash");
      }
      for (const path of [rel, ...inside]) {
        const each = going.get(path);
        if (each && isChanged) changed.push(each);
        going.delete(path);
      }
      return;
    }
    for (const path of [rel, ...inside]) {
      const each = going.get(path);
      if (each) adopt(session, each.remote, each.ours);
      going.delete(path);
    }
  };
  for (const rel of byLength) {
    if (going.get(rel)?.ours.type !== "folder") continue;
    const inside = await everythingIn(root, rel);
    if (inside?.every((path) => going.has(path))) await trash(rel, inside);
  }
  for (const rel of byLength.reverse()) {
    if (going.get(rel)?.ours.type === "file") await trash(rel, []);
  }
  if (byLength.includes(SYNC_IGNORE_FILE)) await takeList(session);
  return changed;
}

/** The paths in the folder `rel`, at any depth; null when one cannot be listed. */
async function everythingIn(root: string, rel: string): Promise<string[] | null> {
  const out: string[] = [];
  try {
    for (const entry of await list(joinRoot(root, rel), { hidden: true })) {
      const path = `${rel}/${String(entry.name)}`;
      // A link is not in the share, and must not go with the folder.
      if (entry.linkTarget) return null;
      out.push(path);
      if (entry.type !== "folder") continue;
      const inside = await everythingIn(root, path);
      if (!inside) return null;
      out.push(...inside);
    }
  } catch {
    return null;
  }
  return out;
}

async function downloadFromOfflineRelay(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
): Promise<SyncEntry[]> {
  const ref = remote.blobRef;
  if (!ref) return [];
  const reqId = newReqId();
  const row: TransferRow = {
    id: reqId,
    shareId: session.share.id,
    path: remote.path,
    absPath: joinRoot(session.share.localRoot, remote.path),
    direction: "download",
    peerId: peer.peerId,
    peerName: `${peer.hostname} (relay)`,
    bytesDone: 0,
    bytesTotal: remote.size,
    status: "active",
  };
  session.uploads.set(`relay-dl:${reqId}`, row);
  publishTransfers();
  try {
    const adapter = getBlobRelayAdapter();
    const cipher = await adapter.downloadBlob(ref);
    const plain = await decryptShareBlob(
      session.share.secret,
      session.share.roomId,
      remote.hash,
      cipher,
    );
    const copy = new Uint8Array(plain.byteLength);
    copy.set(plain);
    const blob = new Blob([copy.buffer], { type: "application/octet-stream" });
    if (!(await verifyBlobHash(blob, remote.hash))) {
      throw new Error("relay blob plaintext hash mismatch");
    }
    row.bytesDone = blob.size;
    row.bytesTotal = blob.size;
    const told = await finalizeDownload(session, remote, peer, "", blob);
    row.status = "done";
    return told;
  } catch (err) {
    console.warn("[folder-sync/relay] download failed", remote.path, err);
    row.status = "error";
    return [];
  } finally {
    session.uploads.delete(`relay-dl:${reqId}`);
    publishTransfers();
  }
}

/** Settles a file that came whole, `blob` being checked by its hash. */
async function finalizeDownload(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
  stagePath: string,
  blob: Blob,
): Promise<SyncEntry[]> {
  if (!(await rootHolds(session))) return [];
  const told = await settle(session, remote, peer, blob);
  if (stagePath) await cleanupStaging(stagePath);
  session.share.lastSyncAt = Date.now();
  await persist(session.share);
  if (remote.path === SYNC_IGNORE_FILE) await takeList(session);
  publishSyncedPaths(session);
  publishShares();
  return told;
}

/** Lets go of a file nobody sends (any more): it is asked for again when
 *  somebody next tells of it, and goes on from the pieces that came. */
function giveUpLater(session: Session, reqId: string, download: DownloadState): void {
  timer(
    () => {
      if (session.downloads.get(reqId) !== download) return;
      if (Date.now() - download.at < syncTimes.answerMs) {
        giveUpLater(session, reqId, download);
        return;
      }
      session.downloads.delete(reqId);
      void download.receiver.abort().catch(() => {});
      publishTransfers();
    },
    download.at + syncTimes.answerMs - Date.now(),
  );
}

async function requestDownload(
  session: Session,
  remote: SyncEntry,
  peer: PeerInfo,
): Promise<SyncEntry[]> {
  // One writer for a path. An answer that never came is asked for again.
  for (const [existingReqId, existing] of session.downloads) {
    if (existing.remote.path !== remote.path) continue;
    if (existing.remote.hash === remote.hash && Date.now() - existing.at < syncTimes.answerMs)
      return [];
    await existing.receiver.abort().catch(() => {});
    session.downloads.delete(existingReqId);
  }

  const reqId = newReqId();
  const stage = stagingPath(session.share.id, remote.path, remote.hash);
  await ensureParentDirs(stage);
  const receive = async (append: boolean) => {
    const receiver = new StreamingChunkReceiver({
      writer: await openWrite(stage, {
        append,
        mime: "application/octet-stream",
        versioning: false,
      }),
      expectedHash: remote.hash,
      expectedPath: remote.path,
      expectedSize: remote.size,
    });
    return { receiver, offset: await receiver.prepare() };
  };
  let { receiver, offset } = await receive(true);

  // The whole file is here already (it ended just before it was put in its
  // place): nothing to ask for.
  if (offset === remote.size && remote.size > 0) {
    await receiver.close();
    const staged = await readBlob(stage).catch(() => null);
    if (staged && (await verifyBlobHash(staged, remote.hash)))
      return finalizeDownload(session, remote, peer, stage, staged);
    ({ receiver, offset } = await receive(false));
  }

  const row: TransferRow = {
    id: reqId,
    shareId: session.share.id,
    path: remote.path,
    absPath: joinRoot(session.share.localRoot, remote.path),
    direction: "download",
    peerId: peer.peerId,
    peerName: peer.hostname,
    bytesDone: offset,
    bytesTotal: remote.size,
    status: "active",
  };
  const download: DownloadState = {
    receiver,
    stagePath: stage,
    row,
    remote,
    peer,
    at: Date.now(),
  };
  session.downloads.set(reqId, download);
  giveUpLater(session, reqId, download);
  publishTransfers();

  try {
    await promiseFrom(() =>
      session.room.actions.sendNeed(
        {
          v: PROTOCOL_VERSION,
          reqId,
          shareId: session.share.roomId,
          path: remote.path,
          hash: remote.hash,
          ...(offset > 0 ? { offset } : {}),
        },
        peer.peerId,
      ),
    );
    return [];
  } catch (err) {
    await receiver.abort().catch(() => {});
    session.downloads.delete(reqId);
    publishTransfers();
    if (session.share.offlineRelay && remote.blobRef)
      return downloadFromOfflineRelay(session, remote, peer);
    throw err;
  }
}

/** Where the version a peer asks for is: under its name, or beside it when
 *  another one took the name since. */
async function findVersion(
  session: Session,
  path: string,
  hash: string,
): Promise<{ abs: string; blob: Blob } | null> {
  const { share } = session;
  // `path` is what they say: only what they were told of is looked at.
  const told = Object.values(share.synced)
    .filter((entry) => entry.type === "file" && !entry.deleted)
    .filter((entry) => entry.path === path || entry.hash === hash)
    .sort((a, b) => Number(b.path === path) - Number(a.path === path));
  for (const { path: rel } of told) {
    if (session.ignore.isIgnored(rel, false)) continue;
    const abs = joinRoot(share.localRoot, rel);
    if (await throughLink(abs, share.localRoot)) continue;
    const blob = await readBlob(abs).catch(() => null);
    if (!blob || blob.size > MAX_FILE_BYTES) continue;
    if (await verifyBlobHash(blob, hash)) return { abs, blob };
  }
  return null;
}

async function handleNeed(session: Session, payload: NeedPayload, peerId: string): Promise<void> {
  if (roleOf(session.share) === "read-only") return;
  if (session.ignore.isIgnored(payload.path, false)) return;
  const peer = session.peerById.get(peerId);
  const found = await findVersion(session, payload.path, payload.hash);
  if (!found) {
    console.warn("[folder-sync] no longer here as it was asked for", payload.path);
    return;
  }
  const { abs, blob } = found;
  const initialDone =
    payload.offset && payload.offset > 0 && payload.offset < blob.size ? payload.offset : 0;
  const row: TransferRow = {
    id: payload.reqId,
    shareId: session.share.id,
    path: payload.path,
    absPath: abs,
    direction: "upload",
    peerId,
    peerName: peer?.hostname || "peer",
    bytesDone: initialDone,
    bytesTotal: blob.size,
    status: "active",
  };
  session.uploads.set(payload.reqId, row);
  publishTransfers();
  try {
    await sendFileChunks({
      shareId: session.share.roomId,
      reqId: payload.reqId,
      path: payload.path,
      hash: payload.hash,
      bytes: blob,
      offset: payload.offset,
      peerId,
      send: session.room.actions.sendChunk,
      onProgress: (done, total) => {
        row.bytesDone = done;
        row.bytesTotal = total;
        publishTransfers();
      },
    });
    row.status = "done";
    if (peer) noteHad(session, peer, payload);
  } catch (e) {
    row.status = "error";
    console.warn("[folder-sync] upload failed", e);
  }
  publishTransfers();
  setTimeout(() => {
    session.uploads.delete(payload.reqId);
    publishTransfers();
  }, 2000);
}

async function handleChunk(
  session: Session,
  bytes: Uint8Array | null,
  meta: ChunkMeta,
  _peerId: string,
): Promise<void> {
  const dl = session.downloads.get(meta.reqId);
  if (!dl) return;

  let result: Awaited<ReturnType<StreamingChunkReceiver["accept"]>>;
  try {
    result = await dl.receiver.accept(bytes, meta);
  } catch (e) {
    console.warn("[folder-sync] chunk stream failed", dl.remote.path, e);
    await dl.receiver.abort().catch(() => {});
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  dl.at = Date.now();
  dl.row.bytesDone = result.bytesWritten;
  dl.row.bytesTotal = result.bytesTotal;
  publishTransfers();
  if (!result.done) return;

  let stagedBlob: Blob;
  try {
    stagedBlob = await readBlob(dl.stagePath);
  } catch (e) {
    console.warn("[folder-sync] staged read failed", dl.stagePath, e);
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  const ok = await verifyBlobHash(stagedBlob, meta.hash);
  if (!ok) {
    await cleanupStaging(dl.stagePath);
    dl.row.status = "error";
    session.downloads.delete(meta.reqId);
    publishTransfers();
    return;
  }

  await inTurn(session, async () => {
    try {
      const told = await finalizeDownload(session, dl.remote, dl.peer, dl.stagePath, stagedBlob);
      dl.row.status = "done";
      await announce(session, told);
    } catch {
      dl.row.status = "error";
      publishShares();
    }
  });
  publishTransfers();
  session.downloads.delete(meta.reqId);
  publishTransfers();
}

async function pushEntriesToOfflineRelay(
  session: Session,
  changedEntries: SyncEntry[],
): Promise<void> {
  const { share } = session;
  if (!share.offlineRelay || roleOf(share) === "read-only") return;
  const run = async () => {
    const adapter = getBlobRelayAdapter();
    let updatedAny = false;

    for (const entry of changedEntries) {
      if (entry.deleted || entry.type !== "file") continue;
      if (session.ignore.isIgnored(entry.path, false)) continue;
      const latest = propertyAt(share.synced, entry.path);
      if (entry.blobRef || (latest && latest.hash === entry.hash && latest.blobRef)) {
        if (!entry.blobRef && latest?.blobRef) entry.blobRef = latest.blobRef;
        continue;
      }
      try {
        const abs = joinRoot(share.localRoot, entry.path);
        if (await throughLink(abs, share.localRoot)) continue;
        const blob = await readBlob(abs);
        if (blob.size > MAX_FILE_BYTES) continue;
        // Another file by now: it goes out once it was looked at.
        if (!(await verifyBlobHash(blob, entry.hash))) continue;
        const plain = new Uint8Array(await blob.arrayBuffer());
        const cipher = await encryptShareBlob(share.secret, share.roomId, entry.hash, plain);
        const ref = await adapter.uploadBlob(cipher, {
          shareId: share.id,
          roomId: share.roomId,
        });
        entry.blobRef = ref;
        const stored = propertyAt(share.synced, entry.path);
        if (stored && stored.hash === entry.hash && !stored.deleted) {
          stored.blobRef = ref;
        }
        updatedAny = true;
      } catch (err) {
        console.warn("[folder-sync/relay] blob upload failed", entry.path, err);
      }
    }

    if (updatedAny) await persist(share);

    if (!adapter.publishManifest) return;
    try {
      const id = await loadOrCreate();
      const manifestObj: Record<string, unknown> = {
        v: PROTOCOL_VERSION,
        shareId: share.roomId,
        pubkey: id.signingPubkey,
        ...(session.room.deviceId ? { deviceId: session.room.deviceId } : {}),
        hostname: hostnameCache,
        entries: allSyncedEntries(session),
        vectorClock: share.vectorClock,
        ts: Date.now(),
      };
      if (share.writeKey && typeof sign.signWriteCapability === "function") {
        manifestObj.writeSig = await sign.signWriteCapability(manifestObj, share.writeKey);
      }
      const sig = await sign.signPayload(manifestObj, id.signingPrivateKey);
      const snapshot: RelayManifestSnapshot = {
        ...(manifestObj as Omit<RelayManifestSnapshot, "sig">),
        sig,
      };
      const encrypted = await encryptShareManifest(share.secret, share.roomId, snapshot);
      await adapter.publishManifest(share.roomId, encrypted);
    } catch (err) {
      console.warn("[folder-sync/relay] manifest publish failed", share.id, err);
    }
  };
  const prev = session.relayPushPromise ?? Promise.resolve();
  const next = prev.catch(() => {}).then(run);
  session.relayPushPromise = next;
  try {
    await next;
  } finally {
    if (session.relayPushPromise === next) session.relayPushPromise = null;
  }
}

async function pullFromOfflineRelay(session: Session): Promise<number> {
  const { share } = session;
  if (!share.offlineRelay || share.paused) return 0;
  const adapter = getBlobRelayAdapter();
  if (!adapter.fetchManifests) return 0;
  let rawManifests: Uint8Array[];
  try {
    rawManifests = await adapter.fetchManifests(share.roomId);
  } catch (err) {
    console.warn("[folder-sync/relay] manifest fetch failed", share.id, err);
    return 0;
  }

  const selfPubkey = current()?.signingPubkey;
  let appliedSnapshots = 0;

  for (const raw of rawManifests) {
    let snapshot: RelayManifestSnapshot;
    try {
      snapshot = await decryptShareManifest(share.secret, share.roomId, raw);
    } catch (err) {
      console.warn("[folder-sync/relay] manifest decrypt failed", err);
      continue;
    }
    if (snapshot.v !== PROTOCOL_VERSION || snapshot.shareId !== share.roomId) continue;
    if (
      selfPubkey &&
      snapshot.pubkey === selfPubkey &&
      (!snapshot.deviceId || snapshot.deviceId === session.room.deviceId)
    ) {
      continue;
    }
    if (
      typeof sign.verifyPayload === "function" &&
      !(await sign.verifyPayload(snapshot as RelayManifestSnapshot & Record<string, unknown>))
    ) {
      continue;
    }
    if (share.writePubkey && snapshot.pubkey !== share.creatorPubkey) {
      const okWrite =
        typeof sign.verifyWriteCapability === "function" &&
        (await sign.verifyWriteCapability(
          snapshot as RelayManifestSnapshot & Record<string, unknown>,
          share.writePubkey,
        ));
      if (!okWrite) continue;
    }

    const relayPeer: PeerInfo = {
      peerId: `${RELAY_PEER_PREFIX}${snapshot.pubkey}`,
      pubkey: snapshot.pubkey,
      hostname: snapshot.hostname || "offline peer",
      vectorClock: snapshot.vectorClock,
      lastSeen: snapshot.ts || Date.now(),
      role: "read-write",
      ...(snapshot.deviceId ? { deviceId: snapshot.deviceId } : {}),
    };

    await inTurn(session, () => applyRemoteEntries(session, snapshot.entries, relayPeer));
    share.vectorClock = mergeClocks(share.vectorClock, snapshot.vectorClock);
    appliedSnapshots++;
  }

  if (appliedSnapshots > 0) {
    await persist(share);
    publishSyncedPaths(session);
    publishShares();
  }
  return appliedSnapshots;
}

interface LocalScan {
  changed: SyncEntry[];
  problems: Map<string, ProblemReason>;
}

/** Notes what changed in the folder since it was last looked at, and which
 *  files are not there. Nothing is told, and nothing is deleted yet. In another
 *  folder than the one that was in step (`same` false) what differs from what
 *  was noted was not made from it: it takes the place of nothing, and older
 *  texts there are no changes. */
async function scanLocal(
  share: ShareRecord,
  ignore: SyncIgnoreMatcher,
  same = true,
): Promise<LocalScan | null> {
  const self = me();
  const scan = await walkLocalTree(
    share.localRoot,
    self,
    (rel) => propertyAt(share.synced, rel)?.seq ?? 0,
    share.synced,
    ignore,
  );
  if (!scan.rootAvailable) return null;
  const problems = new Map<string, ProblemReason>();
  for (const path of scan.unavailable) problems.set(path, "unreadable");
  for (const path of scan.links) problems.set(path, "link");
  for (const path of scan.large) problems.set(path, "large");
  const changed: SyncEntry[] = [];
  for (const [rel, found] of scan.entries) {
    const noted = propertyAt(share.synced, rel) ?? null;
    const { type, hash, size, mtime } = found;
    const like = noted && !noted.deleted && versionOf(noted) === versionOf(found);
    const from = same || like ? noted : null;
    const here = localVersion(rel, from, { at: "there", type, hash, size, mtime }, self, mtime);
    delete share.missing?.[rel];
    if (here && here !== noted) changed.push(noteOwn({ share }, here));
  }
  const unlisted = [...problems.keys()];
  const now = Date.now();
  for (const [rel, noted] of Object.entries(share.synced)) {
    if (noted.deleted || scan.entries.has(rel)) continue;
    if (ignore.isIgnored(rel, noted.type === "folder")) continue;
    if (unlisted.some((at) => rel === at || at === "" || rel.startsWith(at + "/"))) {
      delete share.missing?.[rel];
      continue;
    }
    if (await throughLink(joinRoot(share.localRoot, rel), share.localRoot)) {
      problems.set(rel, "link");
      delete share.missing?.[rel];
      continue;
    }
    (share.missing ??= {})[rel] ??= now;
  }
  return { changed, problems };
}

/** What is not in the folder though it was synced. */
interface Missing {
  /** Every path, whatever may have become of it. */
  readonly paths: readonly string[];
  readonly files: number;
  readonly folders: number;
  /** The files of them that are nowhere else in the folder. */
  readonly lost: number;
  /** How many files the folder had. */
  readonly known: number;
  /** Too many are lost to tell of it without asking. */
  readonly stop: "empty" | "many" | null;
}

function missingFiles(
  share: ShareRecord,
  ignore: SyncIgnoreMatcher,
  notSeen: readonly string[] = Object.keys(share.missing ?? {}),
): Missing {
  const paths = notSeen.filter((rel) => {
    const noted = propertyAt(share.synced, rel);
    return !!noted && !noted.deleted && !ignore.isIgnored(rel, noted.type === "folder");
  });
  const gone = new Set(paths);
  const here = new Set<string>();
  for (const { path, type, hash, deleted } of Object.values(share.synced))
    if (type === "file" && !deleted && !gone.has(path)) here.add(hash);
  const files = paths.filter((rel) => propertyAt(share.synced, rel)?.type === "file");
  // One that goes on under another name, or has its like, is not lost. That
  // is only good for this count: what is missing is missing.
  const lost = files.filter((rel) => !here.has(propertyAt(share.synced, rel)?.hash ?? "")).length;
  const known = liveFiles(share, ignore);
  const many = manyDeleted(lost, known, DELETION_LIMITS);
  return {
    paths,
    files: files.length,
    folders: paths.length - files.length,
    lost,
    known,
    stop: !many ? null : lost === known ? "empty" : "many",
  };
}

/** Forgets every one of `paths`: what is not known here comes as new from
 *  whoever has it. */
function forget(share: ShareRecord, paths: readonly string[]): void {
  const back = new Set(paths);
  const kept = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([rel]) => !back.has(rel)));
  share.synced = kept(share.synced);
  share.missing = kept(share.missing ?? {});
}

/** Notes the deletion of every path in `gone`, to be told. */
function noteDeletions(share: ShareRecord, gone: Iterable<string>): SyncEntry[] {
  const told: SyncEntry[] = [];
  for (const rel of gone) {
    const noted = propertyAt(share.synced, rel) ?? null;
    const deleted = localVersion(rel, noted, { at: "gone" }, me(), Date.now());
    if (deleted && deleted !== noted) told.push(noteOwn({ share }, deleted));
    else delete share.missing?.[rel];
  }
  return told;
}

/** Looks again at what was not there, once some time went by: what is still
 *  not there, in folders that say what they hold, was deleted. */
function confirmLater(session: Session): void {
  if (session.confirm) clearTimeout(session.confirm);
  session.confirm = null;
  const seen = Object.values(session.share.missing ?? {});
  if (!seen.length || session.closed) return;
  const due = seen.reduce((a, b) => Math.max(a, b), 0) + syncTimes.deletionConfirmMs - Date.now();
  session.confirm = timer(
    () => {
      later(session, () => confirmDeletions(session));
    },
    Math.min(Math.max(due, 0), syncTimes.deletionConfirmMs) + 1,
  );
}

async function confirmDeletions(session: Session): Promise<void> {
  const { share, ignore } = session;
  if (!(await rootHolds(session))) return;
  const at = listedPaths(share.localRoot);
  const gone: string[] = [];
  const back: string[] = [];
  for (const rel of Object.keys(share.missing ?? {})) {
    const where = await at(rel);
    if (where === "gone") gone.push(rel);
    else delete share.missing?.[rel];
    if (where === "there") back.push(rel);
    if (where === null || where === "link") session.problems.set(rel, where ?? "unreadable");
  }
  const missing = missingFiles(share, ignore);
  if (missing.stop) {
    await stopShare(share, missing.stop, missing);
    return;
  }
  const told = noteDeletions(share, gone);
  for (const entry of told) session.had.delete(entry.path);
  if (gone.includes(SYNC_IGNORE_FILE)) await takeList(session);
  await announce(session, told);
  if (back.length) await takeLocalChanges(session, back);
}

/** `rels`, each after the folders it is in that nobody was told of yet. */
function withNewFolders(share: ShareRecord, rels: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const rel of rels) {
    const names = rel.split("/");
    for (let depth = 1; depth < names.length; depth++) {
      const parent = names.slice(0, depth).join("/");
      const noted = propertyAt(share.synced, parent);
      if (!noted || noted.deleted) out.add(parent);
    }
    out.add(rel);
  }
  return out;
}

/** Notes and tells what changed on this desktop: at `paths` (absolute), or
 *  anywhere in the folder. */
async function takeLocalChanges(session: Session, paths: readonly string[] | null): Promise<void> {
  const { share } = session;
  const rels = paths
    ?.map((abs) => (abs.startsWith("/") ? relFromRoot(share.localRoot, abs) : abs))
    .filter((rel): rel is string => !!rel && !isOwnName(rel));
  const ignoreChanged = !!rels?.includes(SYNC_IGNORE_FILE);
  if (ignoreChanged) session.ignore = await loadIgnore(share);

  // Read-only shares never publish local changes to peers.
  if (roleOf(share) !== "read-only") {
    const told: SyncEntry[] = [];
    // Newly un-ignored files, and what a folder that came brought along, are
    // found by looking at everything.
    let all = !rels || ignoreChanged;
    const listing = listOnce();
    for (const rel of all ? [] : withNewFolders(share, rels ?? [])) {
      const noted = propertyAt(share.synced, rel) ?? null;
      const wasBlocked = session.problems.get(rel);
      const here = await versionHere(session, rel);
      if (!here) continue;
      if (session.ignore.isIgnored(rel, (here.ours ?? noted)?.type === "folder")) continue;
      session.problems.delete(rel);
      if (wasBlocked) askManifests(session);
      if (here.look.at === "gone") {
        const now = Date.now();
        for (const [path, entry] of Object.entries(share.synced))
          if (!entry.deleted && (path === rel || path.startsWith(rel + "/")))
            (share.missing ??= {})[path] ??= now;
        continue;
      }
      delete share.missing?.[rel];
      if (!here.ours || here.ours === noted) continue;
      const known = (at: string) => shared(share, at);
      if (!noted && (await spelledHere(share.localRoot, rel, known, listing))) {
        // A look at everything finds it by the name it has.
        all = true;
        continue;
      }
      if (here.ours.type === "folder") all = true;
      told.push(noteOwn(session, here.ours));
    }
    if (all) {
      if (!(await rootHolds(session))) return;
      const scan = await scanLocal(share, session.ignore);
      if (scan) {
        told.push(...scan.changed);
        for (const [path, why] of session.problems)
          if (unseen(why) || why === "large") session.problems.delete(path);
        for (const [path, why] of scan.problems) session.problems.set(path, why);
      }
    }
    // The file whose name stood in the way may be gone, or in the share now.
    const spelled = [...session.problems.entries()].flatMap(([path, why]) =>
      why === "spelling" &&
      rels?.some((rel) => (plainPath(path) + "/").startsWith(plainPath(rel) + "/"))
        ? [path]
        : [],
    );
    for (const path of spelled) session.problems.delete(path);
    await announce(session, told);
    if (spelled.length) askManifests(session);
    confirmLater(session);
  }
  await persist(share);
  publishSyncedPaths(session);
  publishShares();
}

/** Asks everybody again for what they have. */
function askManifests(session: Session): void {
  for (const peerId of session.peerById.keys()) {
    void promiseFrom(() =>
      session.room.actions.sendManGet(
        {
          v: PROTOCOL_VERSION,
          reqId: newReqId(),
          shareId: session.share.roomId,
          since: session.share.vectorClock,
        },
        peerId,
      ),
    ).catch(() => {});
  }
}

/** Tells everybody of `entries`, which are noted already. */
async function announce(session: Session, entries: SyncEntry[]): Promise<void> {
  if (!entries.length || session.closed) return;
  const { share } = session;
  const id = await loadOrCreate();
  await persist(share);

  if (share.offlineRelay) {
    await pushEntriesToOfflineRelay(session, entries);
  }

  const base = {
    v: PROTOCOL_VERSION,
    shareId: session.share.roomId,
    pubkey: id.signingPubkey,
    entries,
    vectorClock: share.vectorClock,
    ...(session.room.deviceId ? { deviceId: session.room.deviceId } : {}),
  };
  const writeSig =
    share.writeKey && typeof sign.signWriteCapability === "function"
      ? await sign.signWriteCapability(base, share.writeKey)
      : undefined;
  const signedObj = writeSig ? { ...base, writeSig } : base;
  const sig = await sign.signPayload(signedObj, id.signingPrivateKey);
  const payload: ChgPayload = { ...signedObj, sig };
  await session.room.actions.sendChg(payload);
  share.lastSyncAt = Date.now();
  await persist(share);
  publishSyncedPaths(session);
  publishShares();
}

function onPeerJoined(session: Session, peer: PeerInfo): Promise<void> {
  return promiseFrom(async () => {
    session.peerById.set(peer.peerId, peer);
    const clockChanged = recordPeerClock(
      session.share,
      peer.pubkey,
      peer.vectorClock,
      peer.deviceId,
    );
    const collected = runTombstoneGcOnShare(session.share, { peers: session.peerById.values() });
    if (clockChanged || collected.length > 0) {
      await persist(session.share);
    }
    publishShares();
    // Exchange manifests.
    return session.room.actions.sendManGet(
      {
        v: PROTOCOL_VERSION,
        reqId: newReqId(),
        shareId: session.share.roomId,
        since: session.share.vectorClock,
      },
      peer.peerId,
    );
  });
}

function allSyncedEntries(session: Session): SyncEntry[] {
  if (roleOf(session.share) === "read-only") return [];
  return Object.values(session.share.synced).filter(
    (entry) =>
      !blocked(session, entry.path) &&
      !session.ignore.isIgnored(entry.path, entry.type === "folder"),
  );
}

/** Ends a share's session, if it has one, and waits: for its folder, or for
 *  the user's word. Nothing is told and nothing taken until then. */
async function stopShare(
  share: ShareRecord,
  why: StopReason,
  what: Partial<Missing> = {},
  rootId = share.rootId,
): Promise<void> {
  const before = stopped.get(share.id);
  const { paths = [], known = 0, folders = 0 } = what;
  // In another folder everything counts that is not there.
  const files = (why === "other" ? what.files : what.lost) ?? 0;
  const missing = new Set(paths);
  const same =
    before?.why === why &&
    before.rootId === rootId &&
    before.known === known &&
    before.missing.size === missing.size &&
    paths.every((path) => before.missing.has(path));
  const question = same ? before.question : nextQuestion++;
  const tries = before?.tries ?? 0;
  await persist(share);
  await closeSession(share.id);
  clearStop(share.id);
  console.warn("[folder-sync] stopped:", why, share.localRoot, files, "of", known);
  const wait = Math.min(syncTimes.stoppedRetryMs * 2 ** tries, syncTimes.stoppedRetryMaxMs);
  const retry = timer(() => {
    void startSession(share).catch((error: unknown) => {
      console.warn("[folder-sync] start session failed", share.id, error);
    });
  }, wait);
  stopped.set(share.id, {
    question,
    why,
    files,
    folders,
    known,
    rootId,
    missing,
    tries: tries + 1,
    retry,
  });
  publishShares();
}

function clearStop(shareId: string): void {
  const stop = stopped.get(shareId);
  if (stop?.retry) clearTimeout(stop.retry);
  stopped.delete(shareId);
}

/** Goes on with a share that stopped, as the user said to `question`. */
export async function answerStop(
  shareId: string,
  question: number,
  answer: StopAnswer,
): Promise<void> {
  // A share that stopped looks again by itself now and then; what that finds is
  // no answer, and must not swallow one.
  for (let look = starting.get(shareId); look; look = starting.get(shareId))
    await look.catch(() => {});
  const session = sessions.get(shareId);
  if (session?.held) {
    if (answer !== "again") await inTurn(session, () => answerHeld(session, question, answer));
    return;
  }
  const share = configuredShares.get(shareId);
  const stop = stopped.get(shareId);
  if (!share || stop?.question !== question) return;
  await startSession(share, { ...stop, answer });
}

async function answerHeld(
  session: Session,
  question: number,
  answer: "delete" | "keep",
): Promise<void> {
  const held = session.held;
  if (held?.question !== question) return;
  session.held = null;
  // What went before is not asked about again.
  delete session.share.hastyTaken;
  const told: SyncEntry[] = [];
  const going: Going[] = [];
  for (const remote of held.entries.values()) {
    const { look, ours } = (await versionHere(session, remote.path)) ?? {};
    if (!look || !ours || ours.deleted) continue;
    // What was changed here while the question stood stays.
    if (answer === "delete" && decide(session, ours, remote, held.from).op === "delete-local")
      going.push({ remote, ours, look, from: held.from });
    else if (roleOf(session.share) === "read-write") told.push(keep(session, ours, remote));
  }
  told.push(...(await trashAll(session, going)));
  await persist(session.share);
  publishSyncedPaths(session);
  publishShares();
  await announce(session, told);
}

/** Gives up the user's own lists that others took the place of. `rules` are
 *  what the user was shown: a list that came since is another question. */
export async function agreeToList(shareId: string, rules: readonly string[]): Promise<void> {
  const session = sessions.get(shareId);
  if (!session) return;
  await inTurn(session, async () => {
    const { share } = session;
    if (JSON.stringify(letOutOf(share)) !== JSON.stringify(rules)) return;
    delete share.heldLists;
    await persist(share);
    await takeList(session);
    // What others have there was refused so far.
    askManifests(session);
  });
}

/** What the user said, and to what. */
type Answered = StoppedShare & { answer: StopAnswer };

async function startSession(share: ShareRecord, answered?: Answered): Promise<void> {
  configuredShares.set(share.id, share);
  if (sessions.has(share.id)) return;
  const pending = starting.get(share.id);
  if (pending) return pending;
  if (share.paused) {
    clearSyncedPathsIfBound(share.id);
    return;
  }

  const task = startSessionImpl(share, answered);
  starting.set(share.id, task);
  try {
    await task;
  } finally {
    if (starting.get(share.id) === task) starting.delete(share.id);
  }
}

/** Null while this computer is not on YoreNet. */
async function whenOnline(joining: Promise<ShareRoom>): Promise<ShareRoom | null> {
  try {
    return await joining;
  } catch (error) {
    if (isNotOnline(error)) return null;
    throw error;
  }
}

async function startSessionImpl(share: ShareRecord, answered?: Answered): Promise<void> {
  // A paused or closed session has no VFS watcher. Reconcile the disk before
  // joining the room so the first manifest exchange includes offline edits.
  let resumeDebug = false;
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
      .localStorage;
    resumeDebug = storage?.getItem("yore.sync.resumeDebug") === "1";
  } catch {
    // Storage may be unavailable in tests or private browsing.
  }
  await loadOrCreate();
  const localRole = roleOf(share);

  const root = await lookAtRoot(share.localRoot);
  if ("stopped" in root) return stopShare(share, root.stopped);
  const sameRoot = share.rootId === undefined || share.rootId === root.id;
  const lastList = share.ignoreList ?? "";
  let ignore = await loadIgnore(share);
  if (!sameRoot) {
    // The list of another folder is no change the user made to this one's.
    holdList(share, lastList, share.ignoreList ?? "");
    ignore = await loadIgnore(share);
  }
  if (sameRoot) await showLeft(share, ignore);
  let changed: SyncEntry[] = [];
  let problems = new Map<string, ProblemReason>();
  let notSeen: string[] | undefined;
  const { synced, missing: missed } = share;
  if (!sameRoot) {
    // What is found in another folder is this share's only once it is taken.
    share.synced = { ...synced };
    share.missing = { ...missed };
  }
  if (localRole === "read-write") {
    const scan = await scanLocal(share, ignore, sameRoot);
    if (!scan) return stopShare(share, "unreadable");
    ({ changed, problems } = scan);
    if (!sameRoot) {
      // What cannot be looked at is not known to have been here: should it
      // turn out not to be, that is no deletion.
      const unread = [...problems].flatMap(([path, why]) => (unseen(why) ? [path] : []));
      const under = (rel: string) => unread.some((at) => rel === at || rel.startsWith(`${at}/`));
      forget(share, Object.keys(share.synced).filter(under));
    }
  } else if (!sameRoot) {
    // Nothing is told from here, but an empty place where the folder's drive
    // belongs is not to be filled unasked either.
    const at = listedPaths(share.localRoot);
    notSeen = [];
    for (const rel of Object.keys(share.synced)) if ((await at(rel)) === "gone") notSeen.push(rel);
  }
  const missing = missingFiles(share, ignore, notSeen);
  const { paths, stop } = missing;
  // The answer is one to what was asked: this folder, and these paths.
  const answer =
    answered?.rootId === root.id && paths.every((path) => answered?.missing.has(path))
      ? answered?.answer
      : undefined;
  if (answer === "delete" && sameRoot) {
    const at = listedPaths(share.localRoot);
    const gone: string[] = [];
    for (const rel of Object.keys(share.missing ?? {}))
      if ((await at(rel)) === "gone") gone.push(rel);
    changed.push(...noteDeletions(share, gone));
  } else if (answer === "keep") {
    if (paths.includes(SYNC_IGNORE_FILE)) holdList(share, share.ignoreList ?? "", "");
    forget(share, paths);
  } else if (paths.length && !sameRoot) {
    share.synced = synced;
    if (missed) share.missing = missed;
    else delete share.missing;
    return stopShare(share, "other", missing, root.id);
  } else if (stop) {
    return stopShare(share, stop, missing, root.id);
  }
  // Only now: nothing of the folder that was synced is missing in this one, or
  // the user has said what to do.
  if (root.id === undefined) delete share.rootId;
  else share.rootId = root.id;

  runTombstoneGcOnShare(share);
  await persist(share);
  if (resumeDebug) {
    console.debug("[sync-resume] local scan", {
      localShareId: share.id,
      entriesChanged: changed.length,
      entriesKnown: Object.keys(share.synced).length,
      missing: Object.keys(share.missing ?? {}),
      problems: [...problems],
      ignoreRules: ignore.ruleCount,
      role: localRole,
    });
  }

  const sessionRef: { s?: Session } = {};

  const joining = joinShareRoom(share, {
    getVectorClock: () => sessionRef.s?.share.vectorClock || share.vectorClock,
    getHostname: () => hostnameCache,
    onPeer: (peer) => {
      const s = sessionRef.s;
      if (s) return onPeerJoined(s, peer);
      return undefined;
    },
    onUnproven: (unproven) => {
      const s = sessionRef.s;
      if (!s || (!unproven.length && !s.unproven.length)) return;
      s.unproven = unproven;
      publishShares();
    },
    onPeerLeave: (peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const leavingPeer = s.peerById.get(peerId);
      s.peerById.delete(peerId);
      // Abort in-flight downloads from this peer while keeping staged partial bytes for resume.
      let removedDownloads = false;
      const relayFallbacks: SyncEntry[] = [];
      for (const [reqId, dl] of s.downloads) {
        if (dl.row.peerId !== peerId) continue;
        s.downloads.delete(reqId);
        removedDownloads = true;
        void dl.receiver.abort().catch(() => {});
        if (s.share.offlineRelay && dl.remote.blobRef) relayFallbacks.push(dl.remote);
      }
      if (removedDownloads) publishTransfers();
      publishShares();
      if (relayFallbacks.length && leavingPeer) {
        for (const remote of relayFallbacks)
          later(s, async () => announce(s, await downloadFromOfflineRelay(s, remote, leavingPeer)));
      }
    },
    onManGet: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (peer && payload.since) {
        peer.vectorClock = mergeClocks(peer.vectorClock, payload.since);
        const clockChanged = recordPeerClock(s.share, peer.pubkey, payload.since, peer.deviceId);
        const collected = runTombstoneGcOnShare(s.share, { peers: s.peerById.values() });
        if (clockChanged || collected.length > 0) void persist(s.share);
      }
      const entries = allSyncedEntries(s);
      return s.room.actions.sendManPut(
        {
          v: PROTOCOL_VERSION,
          reqId: payload.reqId,
          shareId: s.share.roomId,
          entries,
        },
        peerId,
      );
    },
    onManPut: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (!peer || peer.role === "read-only") return;
      return inTurn(s, async () => {
        await applyRemoteEntries(s, payload.entries, peer);
        if (s.closed) return;
        runTombstoneGcOnShare(s.share, { peers: s.peerById.values() });
        await persist(s.share);
        await s.room.actions.sendAck(
          {
            v: PROTOCOL_VERSION,
            shareId: s.share.roomId,
            pubkey: current()?.signingPubkey || "",
            vectorClock: s.share.vectorClock,
            ...(s.room.deviceId ? { deviceId: s.room.deviceId } : {}),
          },
          peerId,
        );
        publishSyncedPaths(s);
        publishShares();
      });
    },
    onNeed: (payload, peerId) => {
      const s = sessionRef.s;
      if (s) return handleNeed(s, payload, peerId);
      return undefined;
    },
    onChunk: (bytes, meta, peerId) => {
      const s = sessionRef.s;
      if (s) return handleChunk(s, bytes, meta, peerId);
      return undefined;
    },
    onChg: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      if (!peer || peer.role === "read-only") return;
      return inTurn(s, async () => {
        peer.vectorClock = mergeClocks(peer.vectorClock, payload.vectorClock);
        recordPeerClock(s.share, peer.pubkey, payload.vectorClock, peer.deviceId);
        await applyRemoteEntries(s, payload.entries, peer);
        if (s.closed) return;
        s.share.vectorClock = mergeClocks(s.share.vectorClock, payload.vectorClock);
        runTombstoneGcOnShare(s.share, { peers: s.peerById.values() });
        await persist(s.share);
        if (payload.entries.length > 0) {
          await s.room.actions.sendAck(
            {
              v: PROTOCOL_VERSION,
              shareId: s.share.roomId,
              pubkey: current()?.signingPubkey || "",
              vectorClock: s.share.vectorClock,
              ...(s.room.deviceId ? { deviceId: s.room.deviceId } : {}),
            },
            peerId,
          );
        }
        publishSyncedPaths(s);
        publishShares();
      });
    },
    onAck: (payload, peerId) => {
      const s = sessionRef.s;
      if (!s) return;
      const peer = s.peerById.get(peerId);
      const pubkey = peer?.pubkey || payload.pubkey;
      const deviceId = peer?.deviceId || payload.deviceId;
      if (peer) peer.vectorClock = mergeClocks(peer.vectorClock, payload.vectorClock);
      const clockChanged = recordPeerClock(s.share, pubkey, payload.vectorClock, deviceId);
      const collected = runTombstoneGcOnShare(s.share, { peers: s.peerById.values() });
      if (clockChanged || collected.length > 0) {
        return persist(s.share);
      }
      return undefined;
    },
  });
  const room = await whenOnline(joining);
  if (!room) {
    // Every share is started when it is (bootstrap.ts).
    clearStop(share.id);
    publishShares();
    return;
  }

  const pending = new Set<string>();
  let unsubVfs: FileWatch;
  try {
    unsubVfs = vfsWatch(share.localRoot, (evt) => {
      const s = sessionRef.s;
      if (!s || s.share.paused) return;
      if (evt.kind === "lost") {
        later(s, () => takeList(s));
        return;
      }
      const p = evt.path || evt.to;
      if (p && isUnderRoot(share.localRoot, p) && folderPolicyForPath(p).sync) pending.add(p);
      if (evt.from && isUnderRoot(share.localRoot, evt.from) && folderPolicyForPath(evt.from).sync)
        pending.add(evt.from);
      if (!pending.size) return;
      if (s.debounce) clearTimeout(s.debounce);
      s.debounce = setTimeout(() => {
        const paths = [...pending];
        pending.clear();
        later(s, () => takeLocalChanges(s, paths));
      }, LOCAL_DEBOUNCE_MS);
    });
  } catch (err) {
    await room.leave();
    throw err;
  }

  const session: Session = {
    share,
    room,
    unsubVfs,
    debounce: null,
    downloads: new Map(),
    uploads: new Map(),
    peerById: new Map(),
    unproven: [],
    had: new Map(),
    hasty: new Map(),
    hastyTimer: null,
    made: new Map(),
    problems,
    held: null,
    confirm: null,
    roomLook: null,
    ignore,
    relayPushPromise: null,
    resumeDebug,
    turn: Promise.resolve(),
    closed: false,
  };
  sessionRef.s = session;
  clearStop(share.id);
  sessions.set(share.id, session);
  if (changed.some(({ path, deleted }) => deleted && path === SYNC_IGNORE_FILE))
    await takeList(session);
  confirmLater(session);
  publishSyncedPaths(session);
  publishShares();

  if (share.offlineRelay) {
    if (localRole === "read-write" && changed.length > 0) {
      void pushEntriesToOfflineRelay(session, changed);
    }
    void pullFromOfflineRelay(session);
  }
}

export async function stopSession(shareId: string): Promise<void> {
  try {
    await starting.get(shareId);
  } catch {
    // A failed start has no live resources to stop.
  }
  clearStop(shareId);
  await closeSession(shareId);
}

async function closeSession(shareId: string): Promise<void> {
  const s = sessions.get(shareId);
  if (!s) return;
  s.closed = true;
  if (s.debounce) clearTimeout(s.debounce);
  if (s.confirm) clearTimeout(s.confirm);
  if (s.hastyTimer) clearTimeout(s.hastyTimer);
  if (s.roomLook) clearTimeout(s.roomLook);
  try {
    s.unsubVfs.cancel();
  } catch {
    /* */
  }
  const aborts: Promise<void>[] = [];
  for (const dl of s.downloads.values()) {
    aborts.push(dl.receiver.abort().catch(() => {}));
  }
  s.downloads.clear();
  const leaving = s.room.leave();
  sessions.delete(shareId);
  clearSyncedPathsIfBound(shareId);
  publishTransfers();
  publishShares();
  await Promise.all(aborts);
  try {
    await leaving;
  } catch (error) {
    console.warn("[folder-sync] leave failed", error);
  }
}

export async function startAllSessions(): Promise<void> {
  await refreshHostname();
  const shares = await listShares();
  configuredShares.clear();
  for (const rec of shares) configuredShares.set(rec.id, rec);
  status.setEnabled(shares.length > 0);
  await Promise.all(
    shares.map(async (sh) => {
      try {
        await startSession(sh);
      } catch (e) {
        console.warn("[folder-sync] start session failed", sh.id, e);
      }
    }),
  );
  publishShares();
}

export async function stopAllSessions(): Promise<void> {
  const ids = new Set([...sessions.keys(), ...starting.keys(), ...stopped.keys()]);
  for (const id of ids) await stopSession(id);
  configuredShares.clear();
  clearSyncedPathsIfBound();
  status.setEnabled(false);
  status.setShares([]);
  status.setTransfers([]);
}

export async function reloadShare(shareId: string): Promise<void> {
  await stopSession(shareId);
  const rec = await loadShare(shareId);
  if (rec) configuredShares.set(rec.id, rec);
  else configuredShares.delete(shareId);
  try {
    if (rec && !rec.paused) await startSession(rec);
  } finally {
    publishShares();
  }
}

/** Reload `.syncignore` for a running share and reconcile newly un-ignored files. */
export async function reloadShareIgnore(shareId: string): Promise<number> {
  const s = sessions.get(shareId);
  if (!s) return 0;
  s.ignore = await loadIgnore(s.share);
  publishSyncedPaths(s);
  publishShares();
  if (roleOf(s.share) === "read-write" && !s.share.paused) {
    await inTurn(s, () => takeLocalChanges(s, null));
  }
  return s.ignore.ruleCount;
}

/** Explicitly push current synced files & manifest to the offline Blossom relay. */
export async function pushShareToOfflineRelay(shareId: string): Promise<void> {
  const s = sessions.get(shareId);
  if (!s) return;
  await pushEntriesToOfflineRelay(s, allSyncedEntries(s));
}

/** Explicitly pull and merge offline Blossom relay manifests for a running share. */
export async function syncShareFromOfflineRelay(shareId: string): Promise<number> {
  const s = sessions.get(shareId);
  if (!s) return 0;
  return pullFromOfflineRelay(s);
}

export function getSessions(): Session[] {
  return [...sessions.values()];
}
