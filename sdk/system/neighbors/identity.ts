// Net-fs machine settings: the hostname peers see as the folder name under
// /Neighbors, plus which paths this desktop shares.
//
// The PUBKEY IS NOT OURS. It is the one system identity from sdk/system/identity.ts —
// the Nostr secp256k1 x-only key (64-hex) created at Log On. This subsystem
// used to mint its OWN random 16-byte id here, which meant one desktop
// announced two different keys for itself: Remote Shell advertised the system
// key while file sharing, Surf and every yore6 address used the random one,
// and the YoreNet panel showed the npub next to a URL built from the other.
// There is now exactly one key per machine; only the display name and the
// share list are stored locally.
//
// Persisted in its own IndexedDB DB (`yore-netfs`, store `identity`,
// key `'me'`) so the share settings survive independently of the keypair.

import { randomHostname } from "./hostnames.ts";
import { computerNameHost } from "../../platform/computer-name.ts";
import { DEFAULT_SHARED } from "./internal/protocol.ts";
import { property as busProperty } from "../bus.ts";
import { loadOrCreate } from "../identity/internal/keys.ts";

import {
  identityPersistence,
  identityPersistenceRevision,
  assertIdentityPersistenceRevision,
} from "../identity/internal/identity-persistence.ts";
import { hasRealFiles } from "../../platform/real-files.ts";
import { YoreError } from "../../std/errors.ts";
import { appDataFolder, folder } from "../files.ts";
import { checkMayGive } from "../files/internal/files-binding.ts";
import { forDesktop } from "../program/internal/calling.ts";
import { neighborsWorkerTransport } from "./internal/transport.ts";
import { sharedPathIn } from "../sharing/internal/reserved.ts";

/** What a computer shares before its user has said anything. Yore's own
 *  files in a browser hold what was put there to be found, so sharing is on;
 *  the computer's real files are opened to others only when asked. */
function firstShares(): { sharedPaths: string[]; sharingEnabled: boolean } {
  if (!hasRealFiles()) return { sharedPaths: [DEFAULT_SHARED], sharingEnabled: true };
  const [home, shared] = [folder("home"), folder("shared")];
  // The user's own public folder, whatever it is called. (Set to the home
  // folder itself, or outside it, there is none.)
  const sharedPaths = shared.startsWith(`${home}/`) ? [shared.slice(home.length)] : [];
  return { sharedPaths, sharingEnabled: false };
}

// Bus properties mirroring the persisted state. Initial values match the
// defaults applied when no identity record exists yet; getIdentity()
// updates them once the IDB record is loaded.
export const TOPIC_SHARED_PATHS = "yore.netfs.shared-paths";
export const TOPIC_SHARING_ENABLED = "yore.netfs.enabled";
export const sharedPathsProp = busProperty(TOPIC_SHARED_PATHS, [DEFAULT_SHARED]);
export const sharingEnabledProp = busProperty(TOPIC_SHARING_ENABLED, true);
export const TOPIC_HOSTNAME = "yore.netfs.hostname";
/** The computer name, once the record has loaded ("" before). */
export const hostnameProp = busProperty(TOPIC_HOSTNAME, "");

export interface NetFsIdentity {
  pubkey: string;
  hostname: string;
  sharedPaths: string[];
  sharingEnabled: boolean;
  createdTs?: number;
}

let cached: NetFsIdentity | null = null;
let stopFollowing: (() => void) | null = null;
let cacheRevision = identityPersistenceRevision();
/** Counts what became of the stored record: only the newest is adopted. */
let heard = 0;
/** The last change that is being stored. */
let turn: Promise<unknown> = Promise.resolve();
/** Counts what was asked of the list. A folder's disk may take long to say
 *  whether it may be shared, and what was asked meanwhile counts more. */
let asked = 0;
/** By folder, when it was last taken off the list. */
const withdrawn = new Map<string, number>();
/** What the disk said last may not be shared. */
const refused = new Set<string>();
function syncIdentityLifetime(): void {
  const revision = identityPersistenceRevision();
  if (revision === cacheRevision) return;
  cacheRevision = revision;
  cached = null;
  sharedPathsProp.set([DEFAULT_SHARED]);
  sharingEnabledProp.set(!hasRealFiles());
  hostnameProp.set("");
  stopFollowing?.();
  stopFollowing = null;
  heard++;
  turn = Promise.resolve();
  withdrawn.clear();
  refused.clear();
}

/** Puts what is stored on the loaded record (its holders keep it) and the
 *  bus properties. */
function adopt(rec: NetFsIdentity, stored: NetFsIdentity): void {
  rec.hostname = computerNameHost()?.read() || stored.hostname;
  if (stored.sharedPaths.join("\0") !== sharedPathsProp.get().join("\0"))
    sharedPathsProp.set([...stored.sharedPaths]);
  rec.sharedPaths = [...stored.sharedPaths];
  rec.sharingEnabled = stored.sharingEnabled;
  sharingEnabledProp.set(rec.sharingEnabled);
  hostnameProp.set(rec.hostname);
}

/** Hears another process (Settings, where each app is one) change what this
 *  computer shares. */
function followStored(rec: NetFsIdentity): void {
  const revision = cacheRevision;
  const follow = async (): Promise<void> => {
    const mine = ++heard;
    const isNewest = () => mine === heard && cached === rec && cacheRevision === revision;
    const stored = await readRecord();
    if (!stored || !isNewest()) return;
    // What is no longer shared goes at once: only what is new waits for its disk.
    const known = new Set(rec.sharedPaths);
    const listed = shareable(stored.sharedPaths);
    adopt(rec, { ...stored, sharedPaths: listed.filter((path) => known.has(path)) });
    const sharedPaths = await storedPaths(listed);
    if (isNewest()) adopt(rec, { ...stored, sharedPaths });
  };
  stopFollowing?.();
  stopFollowing =
    identityPersistence().onIdentityChange?.(() => {
      follow().catch((error: unknown) => {
        console.error("[net-fs] could not re-read what is shared", error);
      });
    }) ?? null;
}

/** Changes the stored record as it is by now: another process may have written
 *  it since `rec` was read. One change after the other, and none waits for a disk. */
function change(rec: NetFsIdentity, update: (now: NetFsIdentity) => void): Promise<void> {
  const done = turn.then(async () => {
    const now = (await readRecord()) ?? { ...rec };
    now.sharedPaths = notRefused(now.sharedPaths);
    update(now);
    await writeRecord(now);
    heard++;
    adopt(rec, now);
  });
  turn = done.catch(() => {});
  return done;
}

async function readRecord(): Promise<NetFsIdentity | null> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  const record = await owner.readNeighborIdentity();
  assertIdentityPersistenceRevision(revision);
  return record;
}

async function writeRecord(rec: NetFsIdentity): Promise<void> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  await owner.writeNeighborIdentity(rec);
  assertIdentityPersistenceRevision(revision);
}

// The machine's pubkey — the system identity's Nostr x-only key (64-hex).
// Minting one here is exactly the bug this module used to have; always go
// through sdk/system/identity.ts so every subsystem announces the same key.
async function machinePubkey(): Promise<string> {
  return (await loadOrCreate()).nostrPubkey;
}

export async function getIdentity() {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.getIdentity();
  syncIdentityLifetime();
  if (cached) return cached;
  // The key comes from the system identity, never from the stored record —
  // a record written before unification still carries the retired 16-byte
  // random id, and it must not win.
  const revision = identityPersistenceRevision();
  const pubkey = await machinePubkey();
  assertIdentityPersistenceRevision(revision);
  await storedPaths((await readRecord())?.sharedPaths ?? []);
  assertIdentityPersistenceRevision(revision);
  // The disks may have taken long: what is stored by now counts.
  let rec = await readRecord();
  assertIdentityPersistenceRevision(revision);
  if (!rec) {
    rec = {
      pubkey,
      hostname: randomHostname(),
      ...firstShares(),
      createdTs: Date.now(),
    };
    await writeRecord(rec);
  } else {
    let dirty = false;
    if (rec.pubkey !== pubkey) {
      rec.pubkey = pubkey;
      dirty = true;
    }
    if (!Array.isArray(rec.sharedPaths)) {
      rec.sharedPaths = firstShares().sharedPaths;
      dirty = true;
    }
    const paths = notRefused(rec.sharedPaths);
    if (paths.join("\n") !== rec.sharedPaths.join("\n")) {
      rec.sharedPaths = paths;
      dirty = true;
    }
    if (typeof rec.sharingEnabled !== "boolean") {
      rec.sharingEnabled = firstShares().sharingEnabled;
      dirty = true;
    }
    if (dirty) await writeRecord(rec);
  }
  assertIdentityPersistenceRevision(revision);
  const system = computerNameHost()?.read();
  if (system) rec.hostname = system;
  // Two may have asked at once: all hold the one record.
  const first = getIdentitySync();
  if (first) return first;
  cached = rec;
  // Push the persisted values onto the bus props so sync getters and any
  // .on() handlers reflect what's actually stored. set() is a no-op when
  // the value already matches the (Object.is-equal) default.
  sharedPathsProp.set([...rec.sharedPaths]);
  sharingEnabledProp.set(rec.sharingEnabled);
  hostnameProp.set(rec.hostname);
  followStored(rec);
  return cached;
}

// Sync read of the loaded identity record (pubkey + hostname), or null
// before getIdentity() has resolved once. Lets net-fs / net-web recognize
// "me" (loopback + listing your own machine under /Neighbors or Surf)
// without awaiting.
export function getIdentitySync() {
  syncIdentityLifetime();
  return cached;
}

export async function setHostname(name: string) {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.setHostname(name);
  syncIdentityLifetime();
  // Mutate the cached record in place so anyone holding a reference
  // (e.g. lobby.js after start()) immediately sees the new hostname.
  const rec = cached ?? (await getIdentity());
  const system = computerNameHost();
  const hostname = system ? await system.write(name) : name;
  await change(rec, (now) => {
    now.hostname = hostname;
  });
  rec.hostname = hostname;
  hostnameProp.set(hostname);
  return rec;
}

// Remote-relative paths (e.g. '/Shared', '/Photos') — no /Home prefix.
// Host.js gates list/stat/read/write against this set.
export async function getSharedPaths() {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.getSharedPaths();
  syncIdentityLifetime();
  await getIdentity();
  return sharedPathsProp.get();
}

// Sync read for renderers that need to decide overlay glyphs without
// awaiting IDB. Falls back to the default before identity has loaded
// (the bus property's initial value covers that case).
export function getSharedPathsSync() {
  syncIdentityLifetime();
  return [...sharedPathsProp.get()];
}

export async function setSharedPaths(paths: string[] | null) {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.setSharedPaths(paths);
  syncIdentityLifetime();
  const rec = cached ?? (await getIdentity());
  const mine = ++asked;
  const given = await storedPaths(paths ?? []);
  await change(rec, (now) => {
    now.sharedPaths = given.filter((path) => (withdrawn.get(path) ?? 0) < mine);
  });
  return [...rec.sharedPaths];
}

/** Puts the folder `path` on the list once `check` (its disk may take long)
 *  allows it, unless it was taken off meanwhile. */
export async function addSharedPath(
  path: string,
  check: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  syncIdentityLifetime();
  const mine = ++asked;
  const rec = cached ?? (await getIdentity());
  await check();
  const given = await storedPaths([path]);
  await change(rec, (now) => {
    const isWanted = (each: string) => (withdrawn.get(each) ?? 0) < mine;
    now.sharedPaths = [...new Set([...now.sharedPaths, ...given.filter(isWanted)])];
  });
}

/** Takes the folder `path` off the list. No disk is asked: it is not shared any
 *  more when this resolves. */
export async function removeSharedPath(path: string): Promise<void> {
  syncIdentityLifetime();
  withdrawn.set(path, ++asked);
  const rec = cached ?? (await getIdentity());
  await change(rec, (now) => {
    now.sharedPaths = now.sharedPaths.filter((each) => each !== path);
  });
}

// Master switch for the file-sharing service. When false, host.js
// refuses all peer requests (peers see EOFFLINE-ish silence — we just
// don't respond), and lobby/host startup is skipped. Persisted on the
// identity record so it survives reloads.
export async function getSharingEnabled() {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.getSharingEnabled();
  syncIdentityLifetime();
  await getIdentity();
  return sharingEnabledProp.get();
}

export function getSharingEnabledSync() {
  syncIdentityLifetime();
  return sharingEnabledProp.get();
}

export async function setSharingEnabled(enabled: boolean) {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.setSharingEnabled(enabled);
  syncIdentityLifetime();
  const rec = cached ?? (await getIdentity());
  await change(rec, (now) => {
    now.sharingEnabled = enabled;
  });
  return rec.sharingEnabled;
}

// The one form of the share list, whoever wrote it: each folder once, from the
// home folder, and none that may never be shared. Everything that serves the
// list (host.ts, AppleShare, SMB) trusts it, so it is held here: the disk is
// asked when a folder is added, when the record loads, and when another process
// changes it.
async function storedPaths(paths: readonly unknown[]): Promise<string[]> {
  const listed = shareable(paths);
  await Promise.all(
    listed.map(async (path) => {
      if (await isGiven(folder("home") + path)) refused.delete(path);
      else refused.add(path);
    }),
  );
  return notRefused(listed);
}

/** The same as far as the disks have said, without asking them again. */
const notRefused = (paths: readonly unknown[]): string[] =>
  shareable(paths).filter((path) => !refused.has(path));

/** The same by their names alone. */
function shareable(paths: readonly unknown[]): string[] {
  const kept = new Set<string>();
  for (const path of paths) {
    const shared = typeof path === "string" ? sharedPathIn(path, { folder, appDataFolder }) : null;
    if (shared !== null) kept.add(shared);
  }
  return [...kept];
}

/** Whether what is really at `path` may be shared, whoever put it on the list:
 *  it may be a link to Yore's own. A disk that does not answer says nothing. */
async function isGiven(path: string): Promise<boolean> {
  try {
    await forDesktop(() => checkMayGive(path));
    return true;
  } catch (error) {
    return !(error instanceof YoreError && error.code === "EACCES");
  }
}
