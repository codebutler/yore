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
import { appDataFolder, folder } from "../files.ts";
import { neighborsWorkerTransport } from "./internal/transport.ts";
import { isHiddenIn, sharedPathIn } from "../sharing/internal/reserved.ts";
import { whereItLeads } from "../sharing/internal/where-it-leads.ts";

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
/** The folders that are to be shared and are not: their disk has not said yet
 *  whether they may be (a server that is gone, say). */
export const silentPathsProp = busProperty<string[]>("yore.netfs.silent-paths", []);
/** Those of the shared folders in which the machines on the Yore LAN may change
 *  and delete what is there. In the others they only add files. */
export const changeablePathsProp = busProperty<string[]>("yore.netfs.changeable-paths", []);
/** The folders that were shared and are not any more because they are hidden
 *  ones, until the user is told (`tellOfStoppedShares`). */
const stoppedPathsProp = busProperty<string[]>("yore.netfs.stopped-paths", []);
export const TOPIC_HOSTNAME = "yore.netfs.hostname";
/** The computer name, once the record has loaded ("" before). */
export const hostnameProp = busProperty(TOPIC_HOSTNAME, "");

export interface NetFsIdentity {
  pubkey: string;
  hostname: string;
  sharedPaths: string[];
  sharingEnabled: boolean;
  /** Of `sharedPaths`, those in which machines may change files. None: absent. */
  changeablePaths?: string[];
  /** Hidden folders that were on the list, which the user is still to be told. */
  stopped?: string[];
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
/** Whether a folder may be shared, as its disk said last. One whose disk has
 *  said nothing yet, or could not say, is not shared, and stays stored. */
const given = new Map<string, boolean>();
/** Those of them that lead to a hidden folder, whatever they are called. */
const leadToHidden = new Set<string>();
/** Who is asked now: a disk that is silent is not asked again and again. */
const asking = new Map<string, Promise<boolean | null>>();
/** Asks those again that could not say: soon, then less and less often. */
let again: ReturnType<typeof setTimeout> | undefined;
let pause = 0;
const [AGAIN_MS, MOST_AGAIN_MS] = [1000, 60_000];
/** How often it is asked whether what is served may still be. */
const LOOK_AGAIN_MS = 60_000;
/** How long a start waits for the disks of what is shared. */
const LOAD_MS = 1000;
function syncIdentityLifetime(): void {
  const revision = identityPersistenceRevision();
  if (revision === cacheRevision) return;
  cacheRevision = revision;
  cached = null;
  sharedPathsProp.set([DEFAULT_SHARED]);
  silentPathsProp.set([]);
  changeablePathsProp.set([]);
  stoppedPathsProp.set([]);
  sharingEnabledProp.set(!hasRealFiles());
  hostnameProp.set("");
  stopFollowing?.();
  stopFollowing = null;
  clearTimeout(again);
  heard++;
  turn = Promise.resolve();
  withdrawn.clear();
  given.clear();
  leadToHidden.clear();
  asking.clear();
}

/** Puts what is stored, of its folders those that may be shared, on the loaded
 *  record (its holders keep it) and the bus properties. */
function adopt(rec: NetFsIdentity, stored: NetFsIdentity): void {
  rec.hostname = computerNameHost()?.read() || stored.hostname;
  const say = (listed: typeof sharedPathsProp, now: string[]) => {
    if (now.join("\0") !== listed.get().join("\0")) listed.set([...now]);
  };
  const paths = stored.sharedPaths.filter((path) => given.get(path));
  // (Before the folders: one that is new is never taken for changeable first.)
  say(
    changeablePathsProp,
    paths.filter((path) => stored.changeablePaths?.includes(path)),
  );
  say(sharedPathsProp, paths);
  say(
    silentPathsProp,
    stored.sharedPaths.filter((path) => !given.has(path)),
  );
  say(stoppedPathsProp, stored.stopped ?? []);
  rec.sharedPaths = paths;
  rec.sharingEnabled = stored.sharingEnabled;
  sharingEnabledProp.set(rec.sharingEnabled);
  hostnameProp.set(rec.hostname);
}

/** Adopts what is stored now: what is no longer shared goes at once, and what
 *  is new comes when its disk has answered. */
function take(rec: NetFsIdentity, stored: NetFsIdentity): void {
  const mine = ++heard;
  const revision = cacheRevision;
  const isNewest = () =>
    mine === heard && cached === rec && identityPersistenceRevision() === revision;
  if (!isNewest()) return;
  adopt(rec, stored);
  clearTimeout(again);
  again = undefined;
  pause = AGAIN_MS;
  const askEach = () => {
    again = undefined;
    for (const path of stored.sharedPaths) if (!given.has(path)) void ask(path).then(heardOf);
  };
  const heardOf = (isAllowed: boolean | null) => {
    if (!isNewest()) return;
    adopt(rec, stored);
    if (isAllowed === false) dropNow(rec);
    if (isAllowed !== null || again !== undefined) return;
    again = setTimeout(askEach, pause);
    pause = Math.min(pause * 2, MOST_AGAIN_MS);
  };
  for (const path of stored.sharedPaths) void ask(path).then(heardOf);
}

/** Hears another process (Settings, where each app is one) change what this
 *  computer shares. */
function followStored(rec: NetFsIdentity): void {
  const follow = async (): Promise<void> => {
    const mine = ++heard;
    const stored = await readRecord();
    if (stored && mine === heard)
      take(rec, { ...stored, sharedPaths: shareable(stored.sharedPaths) });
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
    const changed = await updateRecord((stored) => {
      const now = stored ?? { ...rec };
      dropRefused(now, now.sharedPaths);
      update(now);
      return now;
    });
    take(rec, changed);
  });
  turn = done.catch(() => {});
  return done;
}

/** Takes off the stored list what its disk has refused, for good, and leaves
 *  there what the user is to be told of it. */
function dropNow(rec: NetFsIdentity): void {
  change(rec, () => {}).catch((error: unknown) => {
    console.warn("[net-fs] could not take a refused folder off the list:", error);
  });
}

async function readRecord(): Promise<NetFsIdentity | null> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  const record = await owner.readNeighborIdentity();
  assertIdentityPersistenceRevision(revision);
  return record;
}

async function updateRecord(
  update: (stored: NetFsIdentity | null) => NetFsIdentity,
): Promise<NetFsIdentity> {
  const owner = identityPersistence();
  const revision = identityPersistenceRevision();
  let record: NetFsIdentity;
  if (owner.updateNeighborIdentity) record = await owner.updateNeighborIdentity(update);
  else {
    record = update(await owner.readNeighborIdentity());
    assertIdentityPersistenceRevision(revision);
    await owner.writeNeighborIdentity(record);
  }
  assertIdentityPersistenceRevision(revision);
  return record;
}

/** The stored record with all it has to have, or a new one. */
function whole(stored: NetFsIdentity | null, pubkey: string): NetFsIdentity {
  const first = firstShares();
  if (!stored) return { pubkey, hostname: randomHostname(), ...first, createdTs: Date.now() };
  const rec: NetFsIdentity = {
    ...stored,
    pubkey,
    sharingEnabled:
      typeof stored.sharingEnabled === "boolean" ? stored.sharingEnabled : first.sharingEnabled,
  };
  dropRefused(rec, Array.isArray(stored.sharedPaths) ? stored.sharedPaths : first.sharedPaths);
  return rec;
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
  const listed: unknown = (await readRecord())?.sharedPaths;
  await answersOf(Array.isArray(listed) ? shareable(listed) : firstShares().sharedPaths);
  assertIdentityPersistenceRevision(revision);
  // The disks may have taken long: what is stored by now counts.
  const stored = await readRecord();
  let rec = whole(stored, pubkey);
  if (JSON.stringify(rec) !== JSON.stringify(stored))
    rec = await updateRecord((now) => whole(now, pubkey));
  assertIdentityPersistenceRevision(revision);
  // Two may have asked at once: all hold the one record.
  const first = getIdentitySync();
  if (first) return first;
  // Its holders see what may be shared; what is stored has the others, too.
  cached = { ...rec };
  take(cached, rec);
  followStored(cached);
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

/** Puts the folder `path` on the list once `check` (its disk may take long)
 *  allows it; "unshared" when it was taken off meanwhile, which counts. */
export async function addSharedPath(
  path: string,
  check: () => Promise<void> = () => Promise.resolve(),
): Promise<"added" | "reserved" | "hidden" | "unshared"> {
  syncIdentityLifetime();
  const mine = ++asked;
  const rec = cached ?? (await getIdentity());
  await check();
  const [shared] = shareable([path]);
  if (shared === undefined) return isHiddenIn(path, { folder }) ? "hidden" : "reserved";
  // (One that cannot say yet is on the list, and is served once it has.)
  if ((await ask(shared)) === false) return leadToHidden.has(shared) ? "hidden" : "reserved";
  const isWanted = () => (withdrawn.get(shared) ?? 0) < mine;
  await change(rec, (now) => {
    if (isWanted() && !now.sharedPaths.includes(shared)) now.sharedPaths.push(shared);
  });
  return isWanted() ? "added" : "unshared";
}

/** Takes the folder `path` off the list. No disk is asked: it is not shared any
 *  more when this resolves. */
export async function removeSharedPath(path: string): Promise<void> {
  syncIdentityLifetime();
  withdrawn.set(path, ++asked);
  const rec = cached ?? (await getIdentity());
  await change(rec, (now) => {
    now.sharedPaths = now.sharedPaths.filter((each) => each !== path);
    setChangeable(now, path, false);
  });
}

function setChangeable(now: NetFsIdentity, path: string, on: boolean): void {
  const others = (now.changeablePaths ?? []).filter((each) => each !== path);
  if (on) now.changeablePaths = [...others, path];
  else if (others.length) now.changeablePaths = others;
  else delete now.changeablePaths;
}

/** Says whether the machines on the Yore LAN may change and delete what is in the
 *  shared folder `path`. Only Settings asks this: no program lets others in. */
export async function setMachinesMayChange(path: string, on: boolean): Promise<void> {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.setMachinesMayChange(path, on);
  syncIdentityLifetime();
  const rec = cached ?? (await getIdentity());
  await change(rec, (now) => {
    setChangeable(now, path, on && now.sharedPaths.includes(path));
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
// home folder, and none that by its name may never be shared. Everything that
// serves the list (host.ts, AppleShare, SMB) trusts it, so it is held here, and
// only what its disk has allowed, too, gets to them (`adopt`).
function shareable(paths: readonly unknown[]): string[] {
  const kept = new Set<string>();
  for (const path of paths) {
    const shared = typeof path === "string" ? sharedPathIn(path, { folder, appDataFolder }) : null;
    if (shared !== null) kept.add(shared);
  }
  return [...kept];
}

/** The same without what its disk has refused. */
const notRefused = (paths: readonly unknown[]): string[] =>
  shareable(paths).filter((path) => given.get(path) !== false);

/** Leaves on `rec` what of `paths` may be shared. A hidden folder that was is one
 *  the user has to hear of: others were let in there. */
function dropRefused(rec: NetFsIdentity, paths: readonly string[]): void {
  rec.sharedPaths = notRefused(paths);
  // Shared again later, machines may change nothing in it until the user says so.
  for (const path of rec.changeablePaths ?? [])
    if (!rec.sharedPaths.includes(path)) setChangeable(rec, path, false);
  const hidden = paths.filter(
    (path) => typeof path === "string" && (isHiddenIn(path, { folder }) || leadToHidden.has(path)),
  );
  if (hidden.length) rec.stopped = [...new Set([...(rec.stopped ?? []), ...hidden])];
}

/** Asks the disk of every folder that is served whether it may still be: a link
 *  in it may have been changed. One that may not be leaves the list. */
function lookAgain(): void {
  const rec = cached;
  if (!rec || !sharingEnabledProp.get()) return;
  for (const path of sharedPathsProp.get()) {
    // (A disk that is silent since the last time is not asked a second time.)
    if (asking.has(path)) continue;
    void ask(path).then((isAllowed) => {
      if (!isAllowed && cached === rec) dropNow(rec);
    });
  }
}

/** Has `tell` say, once for each, which hidden folders are not shared any more:
 *  those that were when this began, and those a link leads to since, which are
 *  looked for every `every` ms. For the one process that serves the list. */
export function tellOfStoppedShares(
  tell: (path: string) => void,
  every = LOOK_AGAIN_MS,
): () => void {
  const told = new Set<string>();
  const looking = setInterval(lookAgain, every);
  const stop = stoppedPathsProp.on((paths) => {
    const news = paths.filter((path) => !told.has(path));
    const rec = cached;
    if (!news.length || !rec) return;
    for (const path of news) {
      told.add(path);
      tell(path);
    }
    change(rec, (now) => {
      const left = (now.stopped ?? []).filter((path) => !told.has(path));
      if (left.length) now.stopped = left;
      else delete now.stopped;
    }).then(
      () => {
        // Shared once more and stopped once more, it is said once more.
        for (const path of news) told.delete(path);
      },
      (error: unknown) => {
        console.warn("[net-fs] a stopped share may be told of again:", error);
      },
    );
  });
  return () => {
    clearInterval(looking);
    stop();
  };
}

/** Asks the disk of the shared folder `path`; null when it cannot say. Never
 *  fails. */
function ask(path: string): Promise<boolean | null> {
  const pending = asking.get(path);
  if (pending) return pending;
  const answer = isGiven(path).then((isAllowed) => {
    if (isAllowed === null) given.delete(path);
    else given.set(path, isAllowed);
    asking.delete(path);
    return isAllowed;
  });
  asking.set(path, answer);
  return answer;
}

/** Waits until all of `paths` have answered, but no longer than `LOAD_MS`: a
 *  server that is gone may never. */
async function answersOf(paths: readonly string[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((done) => {
    timer = setTimeout(done, LOAD_MS);
  });
  await Promise.race([Promise.all(paths.map(ask)), late]);
  clearTimeout(timer);
}

/** Whether what is really at the shared folder `path` may be shared, whoever
 *  put it on the list: it may be a link to Yore's own, or to a hidden folder. */
async function isGiven(path: string): Promise<boolean | null> {
  const lead = await whereItLeads(folder("home") + path);
  leadToHidden[lead === "hidden" ? "add" : "delete"](path);
  return lead === null ? null : lead === "given";
}
