// Classic Macs in Filer ▸ Neighbors: the AppleTalk station's CLIENT role
// (./service.ts ClientRole) and the Neighbors source over it
// (neighbors/internal/sources.ts NeighborSource). Registered by the wiring
// (./wiring.ts) once the service starts — sdk/system/neighbors does not
// import this module.
//
// DISCOVERY. While the station runs, NBP lookups for `=:AFPServer@*` and
// `=:Workstation@*` (both at once, LOOKUP_MS each): every FAST_MS for
// FAST_FOR_MS after the station comes up, a LAN port comes or goes, or a new
// Mac appears; then every SLOW_MS; and at once (at most every BROWSE_MIN_MS)
// when the Neighbors root is browsed. This station's own server is left out
// by its address. A Mac is keyed by its AppleTalk address, "net.node": what
// NBP reports and the engine connects to, and stable for a VM across its
// boots (Machines pins each VM's MAC and node hint). The engine reports no
// hardware address, so a Mac that comes back on another node is a new host.
// A Mac missing from MISSES_TO_DROP rounds in a row is dropped once a LAN
// port it was seen with is gone (or no guest is left); while its ports are
// all still up it stays, "available" (Macs go quiet).
//
// HOSTS. The display name is the NBP object name (the Macintosh Name in
// Sharing Setup), its "/" shown as ":"; two Macs that NBP lists with the same
// name (NBP itself does not stop that across nodes) are told apart by
// " (net.node)". A Mac with an AFPServer entity offers what FPGetSrvrInfo says
// (asked once per newly seen server, no session): guest when it offers "No
// User Authent", password when it offers a UAM the engine speaks. A Mac with
// only a Workstation entity is listed with File Sharing off and how to turn
// it on.
//
// SESSIONS. Only `connect` (the composite's explicit action) opens one; a
// listing, stat, read or id lookup never does. One AFP session per Mac;
// guest is No User Authent, a password goes by the strongest UAM the server
// offers that the engine speaks (2-Way Randnum, Randnum, then clear text,
// which the sign-in sheet then warns about). Passwords travel source →
// worker → engine as bytes and are never logged. A failed connect never
// leaves a session open.
//
// FILES. Everything is addressed by (volume, directory id, one name): never a
// composed path, so a Mac name with "/" is one name. Directory ids are found
// by walking from the volume root (cached DIR_TTL_MS, invalidated by our own
// changes). Listings page through FPEnumerate (PAGE entries a call) up to
// MAX_LISTING entries. Reads are ranged fork reads of at most MAX_TRANSFER;
// writes truncate and rewrite the data fork in WRITE_CHUNK pieces, then the
// resource fork when the record carries one, then the Finder info. Rights are
// the session's own (the user-access byte of each directory's access
// rights): not writable until known.
//
// Debug: localStorage["yore.appletalk.debug"]="1" — `[appletalk] mac …` and
// `[appletalk] afp …` lines; `yoreAppleTalk.dump().macs`.

import { shownName } from "../../../std/shown-name.ts";
import { YoreError } from "../../../std/errors.ts";
import { now as clockNow } from "../../../std/time.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import {
  MAX_FAR_BYTES,
  pour,
  writeWhole,
  type PieceWriter,
  type PieceWriterAsk,
} from "../../files/internal/piece-writer.ts";
import {
  namesBeside,
  putRightNotice,
  restoreThere,
  writeThere,
  type FilesThere,
  type OpenedFile,
} from "../../neighbors/internal/replace.ts";
import type {
  NeighborCredentials,
  NeighborHost,
  NeighborHostState,
  NeighborReadSource,
  NeighborRecord,
  NeighborSignIn,
  NeighborSource,
  NeighborSourceConnect,
  NeighborSourceMount,
  NeighborVolume,
} from "../../neighbors/internal/sources.ts";
import {
  ACCESS,
  AFP_ERR,
  AfpError,
  AfpSession,
  ATTR,
  bestPasswordUam,
  discover,
  finderFields,
  MAX_TRANSFER,
  NEVER,
  serverInfo,
  UAM,
  uamCode,
  USER_ACCESS,
  userAccess,
  withFinderFields,
  type AfpEntry,
  type NbpEntity,
  type OpenedVolume,
  type ServerInfo,
  type ServerVolume,
} from "./afp.ts";
import { dbg, listSelf } from "./debug.ts";
import { macNameForSegment, macRomanBytes, segmentForMacName } from "./names.ts";
import { STATUS } from "./records.ts";
import type { ClientAttention, ClientRole, LanState, StationAccess } from "./service.ts";
import { typeCreatorFor } from "./types.ts";

/** One NBP lookup's time (the engine answers at its end). */
export const LOOKUP_MS = 1500;
export const FAST_MS = 3000;
export const FAST_FOR_MS = 30_000;
export const SLOW_MS = 30_000;
export const BROWSE_MIN_MS = 2000;
export const MISSES_TO_DROP = 3;
/** Most Macs listed (NBP itself keeps at most 64 entities a lookup). */
export const MAX_MACS = 64;
/** FPEnumerate entries asked per call, and the most a listing collects. */
export const PAGE = 64;
export const MAX_LISTING = 4096;
/** How long a directory's id, rights and listing are trusted. */
export const DIR_TTL_MS = 5000;
/** Most directories a mount remembers, and ids the id index keeps. */
const MAX_DIRS = 2048;
const MAX_IDS = 8192;
/** Most forks one session holds open for reading, and when an unused one
 *  is closed. */
export const MAX_OPEN_FORKS = 8;
export const FORK_IDLE_MS = 60_000;
/** One write call's size. */
export const WRITE_CHUNK = 256 * 1024;
/** AFP 2.x fork offsets are signed 32-bit: the largest file. */
export const MAX_FILE = 0x7fffffff;
/** A resource fork is read whole: at most this. */
export const MAX_RSRC = 16 * 1024 * 1024;
/** Most items a folder delete removes (its contents first). */
export const MAX_DELETE = 2000;
/** A save of unchanged data is detected up to this size. */
const SAME_DATA_MAX = 4 * 1024 * 1024;
/** How long a closing session may take before it is dropped anyway. */
const CLOSE_MS = 2000;

const FINDER_INVISIBLE = 0x4000;
const PREFIX = "atalk:";
const MAC_GLYPH = "px-retro-pc";
const VOLUME_GLYPH = "px-hdd";

/** Seconds from 1970 to 2000 (AFP's epoch), for AFP ↔ ms. */
const AFP_EPOCH_S = 946_684_800;

/** A Mac date as desktop ms: the server's clock is corrected by the offset
 *  read when the volume was opened (FPGetSrvrParms' server time, read with
 *  `localMs` the desktop's own clock at that moment), as AFP prescribes.
 *  Null for "never". */
export function afpDateToMs(
  date: number,
  at: { serverTime: number; localMs: number },
): number | null {
  if (date === NEVER) return null;
  return at.localMs + (date - at.serverTime) * 1000;
}

/** The AFP date (server clock) for desktop ms. */
export function msToAfpDate(ms: number, at: { serverTime: number; localMs: number }): number {
  return at.serverTime + Math.round((ms - at.localMs) / 1000);
}

/** Desktop ms → seconds since 2000 (only for a server we have no time of). */
export function afpNow(ms: number): number {
  return Math.floor(ms / 1000) - AFP_EPOCH_S;
}

const MIME_BY_TYPE: Readonly<Record<string, string>> = {
  TEXT: "text/plain",
  ttro: "text/plain",
  PICT: "image/x-pict",
  JPEG: "image/jpeg",
  GIFf: "image/gif",
  PNGf: "image/png",
  TIFF: "image/tiff",
  BMPf: "image/bmp",
  "PDF ": "application/pdf",
  MooV: "video/quicktime",
  AIFF: "audio/aiff",
  Midi: "audio/midi",
  WAVE: "audio/wav",
  "SIT!": "application/x-stuffit",
};

/** A file's mime: its type code first, then its name's extension. */
export function mimeForMacFile(name: string, macType: string): string {
  return MIME_BY_TYPE[macType] ?? mimeForName(name);
}

/** What the source needs from its surroundings (all injectable). */
export interface MacSourceOptions {
  /** The desktop's clock (records' dates are in it). */
  now?: () => number;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  /** The LAN now (ports a Mac was seen with). */
  lan?: () => LanState | null;
}

/** A directory known on a mount: its id and the session's rights in it. */
interface DirInfo {
  readonly id: number;
  readonly rights: number;
  readonly at: number;
}

/** A mounted volume. */
interface Mount {
  readonly name: string;
  readonly segment: string;
  readonly vol: OpenedVolume;
  /** For date conversion. */
  readonly clock: { serverTime: number; localMs: number };
  /** Volume-relative directory paths ("" the root) → id and rights. */
  readonly dirs: Map<string, DirInfo>;
  /** Volume-relative directory paths → their listing, for DIR_TTL_MS. */
  readonly listings: Map<string, { at: number; records: NeighborRecord[] }>;
  /** File numbers of files that took another's place, and that one's: here they
   *  are one file, whose id stays. */
  readonly renumbered: Map<number, number>;
}

/** A fork held open for ranged reads. */
interface OpenFork {
  readonly fork: number;
  timer: unknown;
  closed: boolean;
  /** Restarts its idle timer. */
  touch: () => void;
}

/** Where a host-relative path is: its Mac, session, mount and the path
 *  inside the volume. */
interface Where {
  readonly mac: Mac;
  readonly session: AfpSession;
  readonly mount: Mount;
  readonly rel: string;
}

interface Mac {
  readonly key: string;
  readonly net: number;
  readonly node: number;
  /** The AFPServer entity (its object name and socket), or null. */
  afp: { object: string; socket: number } | null;
  /** The Workstation entity's object name, or null. */
  workstation: string | null;
  missed: number;
  /** Attached LAN ports when it was last seen. */
  seenWith: readonly string[];
  info: ServerInfo | null;
  /** The name `info` was asked for (asked again when it changes). */
  infoFor: string | null;
  state: Exclude<NeighborHostState, "connecting">;
  message: string | null;
  session: AfpSession | null;
  /** The volumes the session lists. */
  volumes: ServerVolume[];
  readonly mounts: Map<string, Mount>;
  readonly forks: Set<OpenFork>;
  /** A shutdown warning was shown for this session. */
  warned: boolean;
}

/** A host's display name before it is made unique. */
function nameOf(mac: Mac): string {
  const name = mac.afp?.object ?? mac.workstation ?? `Mac ${mac.key}`;
  return shownName(segmentForMacName(name)) || `Mac ${mac.key}`;
}

function codeError(error: unknown, fallback = "EIO"): YoreError {
  if (error instanceof YoreError) return error as YoreError;
  if (error instanceof AfpError) {
    const code =
      {
        [AFP_ERR.objectNotFound]: "ENOENT",
        [AFP_ERR.accessDenied]: "EACCES",
        [AFP_ERR.objectLocked]: "EACCES",
        [AFP_ERR.objectExists]: "EEXIST",
        [AFP_ERR.dirNotEmpty]: "ENOTEMPTY",
        [AFP_ERR.diskFull]: "ENOSPC",
        [AFP_ERR.volLocked]: "EROFS",
        [AFP_ERR.fileBusy]: "EBUSY",
        [AFP_ERR.objectTypeErr]: "ENOTDIR",
        [STATUS.timedOut]: "ETIMEDOUT",
        [STATUS.sessionLost]: "EOFFLINE",
        [STATUS.noSession]: "EOFFLINE",
      }[error.status] ?? fallback;
    return new YoreError(error.message, code);
  }
  return new YoreError(error instanceof Error ? error.message : String(error), fallback);
}

/** A file there, or null when there is none of that name. */
async function fileInfo(
  session: AfpSession,
  volume: number,
  dir: number,
  item: string,
): Promise<AfpEntry | null> {
  try {
    const entry = await session.getInfo(volume, dir, item);
    if (entry.dir) throw new YoreError(`${item} is a folder.`, "EISDIR");
    return entry;
  } catch (error) {
    if (isStatus(error, AFP_ERR.objectNotFound)) return null;
    throw error;
  }
}

/** What is done with the files of one folder there, by name. */
const itemsOf = (session: AfpSession, volume: number, dir: number) => ({
  size: async (item: string) => (await fileInfo(session, volume, dir, item))?.dataLength ?? null,
  remove: (item: string) => session.deleteItem(volume, dir, item),
  rename: (from: string, to: string) =>
    session.renameItem(volume, dir, from, to).catch((error: unknown) => {
      throw codeError(error);
    }),
});

/** One disk of one Mac, from visit to visit: its address is another each time. */
const volumeKey = (mac: Mac, volume: string) => `afp:${nameOf(mac)}:${volume}`;

/** How many letters a name has at most on a classic Mac. */
const MAC_NAME_MAX = 31;

const tooLarge = () => new YoreError("A classic Mac file holds at most 2 GB.", "EFBIG");

const isStatus = (error: unknown, ...statuses: number[]) =>
  error instanceof AfpError && statuses.includes(error.status);

/** A host-relative path's volume segment and the volume-relative rest
 *  ("/Vol/a/b" → ["Vol", "a/b"]). */
function splitRemote(remote: string): { volume: string; rel: string } {
  const parts = remote.replace(/^\/+/, "").split("/");
  return { volume: parts[0] ?? "", rel: parts.slice(1).filter(Boolean).join("/") };
}

const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const leafOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

/** A record's data-fork bytes, whatever carries them (blob, blobs, body). */
async function recordBytes(record: Record<string, unknown>): Promise<Blob> {
  if (record.blob instanceof Blob) return record.blob;
  if (Array.isArray(record.blobs) && record.blobs.every((b) => b instanceof Blob))
    return new Blob(record.blobs);
  const body = record.body;
  if (typeof body === "string") {
    if (body.startsWith("data:")) return await (await fetch(body)).blob();
    // Text: MacRoman when every character has one (what SimpleText reads),
    // else UTF-8. Line breaks are kept as they are.
    const roman = macRomanBytes(body);
    return new Blob([roman ? (roman as BlobPart) : body]);
  }
  return new Blob([]);
}

/** The AppleTalk Neighbors source and the station's client role. */
export class AppleTalkNeighbors implements ClientRole {
  readonly source: NeighborSource;
  readonly #macs = new Map<string, Mac>();
  readonly #listeners = new Set<(host?: string) => void>();
  readonly #noticeListeners = new Set<(text: string) => void>();
  /** "<key>\0<volume>\0<cnid>" → host-relative path. */
  readonly #ids = new Map<string, string>();
  readonly #now: () => number;
  readonly #timers: NonNullable<MacSourceOptions["timers"]>;
  readonly #lan: () => LanState | null;
  #station: StationAccess | null = null;
  #round: Promise<void> | null = null;
  #lastRound = 0;
  #fastUntil = 0;
  #timer: unknown = null;
  #ports: readonly string[] = [];

  constructor(options: MacSourceOptions = {}) {
    this.#now = options.now ?? clockNow;
    this.#timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
      },
    };
    this.#lan = options.lan ?? (() => null);
    this.source = this.#makeSource();
  }

  // ── The client role ────────────────────────────────────────────────

  up(station: StationAccess): void {
    this.#station = station;
    dbg("mac", "station up");
    this.#ports = this.#lan()?.ports ?? [];
    this.#hurry();
  }

  async stopping(lanUp: boolean): Promise<void> {
    dbg("mac", "station stopping", lanUp ? "closing sessions" : "dropping sessions");
    const closes: Promise<void>[] = [];
    for (const mac of this.#macs.values()) {
      const session = mac.session;
      if (!session) continue;
      this.#closeForks(mac);
      if (lanUp)
        closes.push(
          Promise.race([
            session.disconnect(),
            new Promise<void>((r) => this.#timers.setTimeout(r, CLOSE_MS)),
          ]),
        );
      else session.markLost();
    }
    await Promise.all(closes);
  }

  down(reason: string): void {
    dbg("mac", "station down", reason);
    this.#station = null;
    if (this.#timer !== null) this.#timers.clearTimeout(this.#timer);
    this.#timer = null;
    for (const mac of this.#macs.values()) {
      this.#endSession(mac);
      this.#macs.delete(mac.key);
    }
    this.#ids.clear();
    this.#emit();
  }

  sessionLost(handle: number, reason: number): void {
    const mac = this.#bySession(handle);
    if (!mac) return;
    dbg("mac", mac.key, "session lost", reason === 1 ? "closed by the Mac" : "timed out");
    this.#endSession(mac);
    mac.state = "available";
    mac.message = `${nameOf(mac)} closed the connection.`;
    this.#emit(mac.key);
    // It may have shut down: look again.
    this.#hurry();
  }

  attention(handle: number, attention: ClientAttention): void {
    const mac = this.#bySession(handle);
    if (!mac) return;
    const name = nameOf(mac);
    void (async () => {
      let message = "";
      if (attention.flags & 4 && mac.session) {
        message = await mac.session.serverMessage().catch(() => "");
      }
      const extra = message ? ` “${shownName(message, 200)}”` : "";
      if (attention.flags & 1) {
        if (attention.minutes === 0xfff) {
          mac.warned = false;
          this.#notice(`${name} is no longer shutting down.`);
        } else if (attention.minutes > 0) {
          mac.warned = true;
          const m = attention.minutes === 1 ? "1 minute" : `${String(attention.minutes)} minutes`;
          this.#notice(`${name} is shutting down in ${m}.${extra}`);
        }
        // An immediate shutdown says nothing here: its CloseSess follows at
        // once, and the composite tells the user its volumes went (one
        // notice, not two).
      } else if (message) {
        this.#notice(`Message from ${name}:${extra}`);
      }
    })();
  }

  lanChanged(lan: LanState): void {
    const ports = lan.ports ?? [];
    const changed =
      ports.length !== this.#ports.length || ports.some((p) => !this.#ports.includes(p));
    this.#ports = ports;
    if (changed && this.#station) {
      dbg("mac", "LAN ports changed", ports);
      this.#hurry();
    }
  }

  // ── Discovery ──────────────────────────────────────────────────────

  /** Fast rounds for a while, starting now. */
  #hurry(): void {
    this.#fastUntil = Date.now() + FAST_FOR_MS;
    this.#schedule(0);
  }

  #schedule(ms: number): void {
    if (!this.#station) return;
    if (this.#timer !== null) this.#timers.clearTimeout(this.#timer);
    this.#timer = this.#timers.setTimeout(() => {
      this.#timer = null;
      void this.refresh().finally(() => {
        this.#schedule(Date.now() < this.#fastUntil ? FAST_MS : SLOW_MS);
      });
    }, ms);
  }

  /** One discovery round now (joins one already running). */
  refresh(): Promise<void> {
    if (!this.#station) return Promise.resolve();
    this.#round ??= this.#discover().finally(() => {
      this.#round = null;
      this.#lastRound = Date.now();
    });
    return this.#round;
  }

  async #discover(): Promise<void> {
    const station = this.#station;
    if (!station) return;
    const started = Date.now();
    let servers: NbpEntity[];
    let workstations: NbpEntity[];
    try {
      [servers, workstations] = await Promise.all([
        discover(station, "AFPServer", LOOKUP_MS),
        discover(station, "Workstation", LOOKUP_MS),
      ]);
    } catch (error) {
      dbg("mac", "discovery failed", String(error));
      return;
    }
    if (this.#station !== station) return;
    const own = station.serverAddress();
    const ports = this.#lan()?.ports ?? this.#ports;
    const seen = new Set<string>();
    let changed = false;
    const take = (e: NbpEntity, kind: "afp" | "workstation") => {
      const key = `${String(e.net)}.${String(e.node)}`;
      // This desktop's own server (and its YoreNet-peer Chooser proxies),
      // unless the loopback test flag asks for it
      // (localStorage["yore.appletalk.listSelf"]="1": exercise the client path
      // without a Mac — never evidence about a Mac).
      const isOwn = station.isOwnAddress ? station.isOwnAddress(key) : key === own;
      if (isOwn && !listSelf()) return;
      let mac = this.#macs.get(key);
      if (!mac) {
        if (this.#macs.size >= MAX_MACS) return;
        mac = {
          key,
          net: e.net,
          node: e.node,
          afp: null,
          workstation: null,
          missed: 0,
          seenWith: ports,
          info: null,
          infoFor: null,
          state: "available",
          message: null,
          session: null,
          volumes: [],
          mounts: new Map(),
          forks: new Set(),
          warned: false,
        };
        this.#macs.set(key, mac);
        changed = true;
        this.#fastUntil = Date.now() + FAST_FOR_MS;
      }
      if (!seen.has(key)) {
        seen.add(key);
        mac.missed = 0;
        mac.seenWith = ports;
      }
      if (kind === "afp") {
        if (mac.afp?.object !== e.object || mac.afp.socket !== e.socket) changed = true;
        mac.afp = { object: e.object, socket: e.socket };
      } else {
        if (mac.workstation !== e.object) changed = true;
        mac.workstation = e.object;
      }
    };
    for (const e of servers) take(e, "afp");
    for (const e of workstations) take(e, "workstation");
    for (const mac of this.#macs.values()) {
      if (seen.has(mac.key)) {
        // File Sharing turned off: its AFPServer entity is gone.
        if (
          !servers.some((e) => `${String(e.net)}.${String(e.node)}` === mac.key) &&
          mac.afp &&
          !mac.session
        ) {
          mac.afp = null;
          mac.info = null;
          mac.infoFor = null;
          changed = true;
        }
        continue;
      }
      mac.missed++;
      const portGone = mac.seenWith.some((p) => !ports.includes(p)) || ports.length === 0;
      if (mac.missed >= MISSES_TO_DROP && portGone && !mac.session) {
        dbg("mac", mac.key, "dropped", `${String(mac.missed)} rounds missed, its port is gone`);
        this.#forgetIds(mac.key);
        this.#macs.delete(mac.key);
        changed = true;
      }
    }
    dbg(
      "mac",
      "round",
      `${String(servers.length)} servers, ${String(workstations.length)} workstations`,
      `${String(this.#macs.size)} Macs`,
      `${String(Date.now() - started)} ms`,
    );
    if (changed) this.#emit();
    // Server info, once per newly seen server (no session, cheap).
    for (const mac of this.#macs.values()) {
      if (!mac.afp || mac.infoFor === mac.afp.object) continue;
      const asked = mac.afp.object;
      mac.infoFor = asked;
      try {
        const info = await serverInfo(station, {
          net: mac.net,
          node: mac.node,
          socket: mac.afp.socket,
        });
        if (mac.infoFor !== asked) continue;
        mac.info = info;
        dbg("mac", mac.key, "server info", info.machine, info.versions, info.uams);
        this.#emit(mac.key);
      } catch (error) {
        dbg("mac", mac.key, "server info failed", String(error));
        mac.infoFor = null;
      }
    }
  }

  // ── Hosts ──────────────────────────────────────────────────────────

  #emit(host?: string): void {
    for (const fn of this.#listeners) fn(host);
  }

  #notice(text: string): void {
    dbg("mac", "notice", text);
    for (const fn of this.#noticeListeners) fn(text);
  }

  #bySession(handle: number): Mac | null {
    for (const mac of this.#macs.values()) if (mac.session?.handle === handle) return mac;
    return null;
  }

  /** The ways in a server offers, as Neighbors names them. */
  #signIn(mac: Mac): NeighborSignIn[] {
    if (!mac.afp) return [];
    if (!mac.info) return ["guest", "password"];
    const out: NeighborSignIn[] = [];
    if (mac.info.uams.some((u) => uamCode(u) === UAM.guest)) out.push("guest");
    if (bestPasswordUam(mac.info.uams) !== null) out.push("password");
    return out;
  }

  /** The sheet's notice for a server whose best password login is clear text. */
  #passwordNotice(mac: Mac): string | undefined {
    return mac.info && bestPasswordUam(mac.info.uams) === UAM.cleartext
      ? `${nameOf(mac)} sends passwords unencrypted.`
      : undefined;
  }

  hosts(): NeighborHost[] {
    const macs = [...this.#macs.values()].sort((a, b) => a.net - b.net || a.node - b.node);
    const counts = new Map<string, number>();
    for (const mac of macs) counts.set(nameOf(mac), (counts.get(nameOf(mac)) ?? 0) + 1);
    return macs.map((mac) => {
      const base = nameOf(mac);
      const name = (counts.get(base) ?? 0) > 1 ? `${base} (${mac.key})` : base;
      if (!mac.afp)
        return {
          id: mac.key,
          name,
          icon: MAC_GLYPH,
          state: "available" as const,
          signIn: [],
          headline: `File Sharing is off on ${base}.`,
          steps: [
            "On the Mac, open Control Panels ▸ Sharing Setup and click Start under File Sharing.",
            "In Users & Groups, open <Guest> and turn on “Allow guests to connect”, or sign in as a registered user.",
            "Select a folder or disk and choose File ▸ Sharing… to share it.",
          ],
        };
      return {
        id: mac.key,
        name,
        icon: MAC_GLYPH,
        state: mac.state,
        ...(mac.message ? { message: mac.message } : {}),
        signIn: this.#signIn(mac),
      };
    });
  }

  // ── Sessions ───────────────────────────────────────────────────────

  #closeForks(mac: Mac): void {
    for (const open of mac.forks) {
      if (open.timer !== null) this.#timers.clearTimeout(open.timer);
      open.closed = true;
    }
    mac.forks.clear();
  }

  /** The session is gone (lost or closed): nothing of it stays. */
  #endSession(mac: Mac): void {
    this.#closeForks(mac);
    mac.session?.markLost();
    mac.session = null;
    mac.volumes = [];
    mac.mounts.clear();
    mac.warned = false;
    this.#forgetIds(mac.key);
  }

  async connect(id: string, creds?: NeighborCredentials): Promise<NeighborSourceConnect> {
    let mac = this.#macs.get(id);
    if (!mac) return { error: "It is no longer on the network." };
    const station = this.#station;
    if (!station) return { error: "The Yore LAN is not running." };
    if (!mac.afp) {
      // Maybe File Sharing was just turned on: look again first.
      await this.refresh();
      mac = this.#macs.get(id);
      if (!mac) return { error: "It is no longer on the network." };
      if (!mac.afp) return { error: `File Sharing is off on ${nameOf(mac)}.` };
    }
    const name = nameOf(mac);
    if (mac.session) {
      await mac.session.disconnect();
      this.#endSession(mac);
    }
    // What it offers now (one GetStatus, no session): a Mac's Users &
    // Groups may have changed since it was listed.
    let info: ServerInfo;
    try {
      info = await serverInfo(station, { net: mac.net, node: mac.node, socket: mac.afp.socket });
      mac.info = info;
      mac.infoFor = mac.afp.object;
    } catch (error) {
      return this.#unreachable(mac, error);
    }
    const target = mac;
    const offered = this.#signIn(target);
    const notice = this.#passwordNotice(target);
    const ask = (refused?: string): NeighborSourceConnect => {
      target.state = "needs-sign-in";
      target.message = null;
      this.#emit(target.key);
      return {
        needs: "sign-in",
        methods: offered,
        ...(notice ? { message: notice } : {}),
        ...(refused ? { refused } : {}),
      };
    };
    if (!creds) return ask();
    let uam: number;
    let user = "";
    let password: Uint8Array = new Uint8Array(0);
    if (creds.method === "guest") {
      if (!offered.includes("guest")) return ask(`${name} does not allow guests.`);
      uam = UAM.guest;
    } else {
      const best = bestPasswordUam(info.uams);
      if (best === null) return { error: `${name} offers no way to sign in that Yore knows.` };
      uam = best;
      user = creds.user ?? "";
      const bytes = macRomanBytes(creds.password ?? "");
      if (!bytes || bytes.length > 8)
        return ask(
          "A classic Mac password is at most 8 characters, without symbols it cannot type.",
        );
      password = bytes;
    }
    dbg("mac", mac.key, "connect", creds.method, user ? "(with a name)" : "");
    let session: AfpSession;
    try {
      session = await AfpSession.connect(station, {
        net: mac.net,
        node: mac.node,
        socket: mac.afp.socket,
      });
    } catch (error) {
      if (isStatus(error, AFP_ERR.aspServerBusy) || /busy/i.test(String(error)))
        return ask(`${name} has as many people connected as it allows. Try again later.`);
      return this.#unreachable(mac, error);
    }
    try {
      await session.login(uam as 0 | 1 | 2 | 3, user, password);
    } catch (error) {
      password.fill(0);
      await session.disconnect();
      dbg(
        "mac",
        mac.key,
        "login refused",
        error instanceof AfpError ? error.status : String(error),
      );
      if (isStatus(error, AFP_ERR.serverGoingDown)) return ask(`${name} is shutting down.`);
      if (creds.method === "guest") return ask(`${name} does not allow guests.`);
      if (isStatus(error, AFP_ERR.userNotAuth, AFP_ERR.paramErr, AFP_ERR.badUAM))
        return ask("The name or password is not correct.");
      return this.#unreachable(mac, error);
    }
    password.fill(0);
    try {
      mac.volumes = (await session.volumes()).slice(0, 64);
    } catch (error) {
      await session.disconnect();
      return this.#unreachable(mac, error);
    }
    mac.session = session;
    mac.state = "connected";
    mac.message = null;
    dbg("mac", mac.key, "connected", creds.method, `${String(mac.volumes.length)} volumes`);
    this.#emit(mac.key);
    return { ok: true };
  }

  /** A connect that could not reach the Mac: the host's error state. */
  #unreachable(mac: Mac, error: unknown): NeighborSourceConnect {
    const name = nameOf(mac);
    let message: string;
    if (isStatus(error, STATUS.timedOut))
      message = `${name} did not answer. It may be busy or turned off.`;
    else if (/verif|hardware|different/i.test(String(error)))
      message = `${name} is using a different network address than before; try again in a few minutes.`;
    else
      message = `${name} could not be reached (${error instanceof Error ? error.message : String(error)}).`;
    dbg("mac", mac.key, "unreachable", String(error));
    mac.state = "error";
    mac.message = message;
    this.#emit(mac.key);
    return { error: message };
  }

  async disconnect(id: string): Promise<void> {
    const mac = this.#macs.get(id);
    if (!mac) return;
    const session = mac.session;
    // Detached first (so nothing new starts on it), then logged out, then
    // everything of it dropped.
    mac.session = null;
    mac.state = "available";
    mac.message = null;
    if (session) await session.disconnect();
    this.#endSession(mac);
    dbg("mac", id, "disconnected");
    this.#emit(id);
  }

  volumes(id: string): Promise<NeighborVolume[]> {
    const mac = this.#macs.get(id);
    if (!mac?.session) return Promise.resolve([]);
    return Promise.resolve(
      mac.volumes.map((v) => {
        const mount = mac.mounts.get(v.name);
        return {
          id: v.name,
          name: segmentForMacName(v.name),
          icon: VOLUME_GLYPH,
          mounted: !!mount,
          ...(v.hasPassword || mount?.vol.hasPassword ? { needsPassword: true } : {}),
          ...(mount?.vol.readOnly ? { readOnly: true } : {}),
        };
      }),
    );
  }

  async mountVolume(id: string, volume: string, password?: string): Promise<NeighborSourceMount> {
    const mac = this.#macs.get(id);
    const session = mac?.session;
    if (!mac || !session) return { error: "It is not connected." };
    const listed = mac.volumes.find((v) => v.name === volume);
    if (!listed) return { error: `${nameOf(mac)} has no volume named ${volume}.` };
    if (mac.mounts.has(volume)) return { ok: true };
    if (listed.hasPassword && password === undefined) return { needs: "password" };
    const bytes = password === undefined ? null : macRomanBytes(password);
    if (password !== undefined && (!bytes || bytes.length > 8))
      return { needs: "password", refused: "A volume password is at most 8 characters." };
    let vol: OpenedVolume;
    const localMs = this.#now();
    try {
      vol = await session.openVolume(volume, bytes);
    } catch (error) {
      if (isStatus(error, AFP_ERR.accessDenied, AFP_ERR.userNotAuth, AFP_ERR.paramErr))
        return password === undefined
          ? { needs: "password" }
          : { needs: "password", refused: "That is not the volume's password." };
      return { error: codeError(error).message };
    } finally {
      bytes?.fill(0);
    }
    const mount: Mount = {
      name: volume,
      segment: segmentForMacName(volume),
      vol,
      clock: { serverTime: vol.serverTime, localMs },
      dirs: new Map(),
      listings: new Map(),
      renumbered: new Map(),
    };
    try {
      const root = await session.getInfo(vol.id, 2, "");
      mount.dirs.set("", { id: 2, rights: root.accessRights, at: Date.now() });
    } catch (error) {
      dbg("mac", id, "root info failed", String(error));
    }
    const right = await restoreThere(
      volumeKey(mac, volume),
      async (folder) => itemsOf(session, vol.id, (await this.#dir(session, mount, folder)).id),
      (name) => namesBeside(name, undefined, MAC_NAME_MAX),
    );
    mac.mounts.set(volume, mount);
    for (const file of right) this.#notice(putRightNotice(file));
    dbg(
      "mac",
      id,
      "mounted",
      volume,
      vol.readOnly ? "read-only" : "",
      `clock offset ${String(vol.serverTime - afpNow(localMs))} s`,
    );
    this.#emit(id);
    return { ok: true };
  }

  async unmountVolume(id: string, volume: string): Promise<void> {
    const mac = this.#macs.get(id);
    const mount = mac?.mounts.get(volume);
    if (!mac || !mount) return;
    mac.mounts.delete(volume);
    if (!mac.mounts.size) this.#closeForks(mac);
    try {
      await mac.session?.closeVolume(mount.vol.id);
    } catch (error) {
      dbg("mac", id, "close volume failed", String(error));
    }
    dbg("mac", id, "unmounted", volume);
    this.#emit(id);
  }

  // ── Files ──────────────────────────────────────────────────────────

  /** The mount a host-relative path is in, and its volume-relative rest. */
  #where(id: string, remote: string): Where {
    const mac = this.#macs.get(id);
    const session = mac?.session;
    if (!mac || !session) throw new YoreError(`${id} is not connected`, "EOFFLINE");
    const { volume, rel } = splitRemote(remote);
    for (const mount of mac.mounts.values())
      if (mount.segment === volume) return { mac, session, mount, rel };
    throw new YoreError(`No mounted volume at ${remote}`, "ENOENT");
  }

  #nameFor(segment: string): string {
    const name = macNameForSegment(segment);
    if (name === null)
      throw new YoreError(
        `A classic Mac cannot have the name “${segment}” (at most 31 characters it can type).`,
        "EINVAL",
      );
    return name;
  }

  #remember(mount: Mount, rel: string, info: DirInfo): void {
    if (mount.dirs.size >= MAX_DIRS) {
      const oldest = mount.dirs.keys().next().value;
      if (oldest !== undefined) mount.dirs.delete(oldest);
    }
    mount.dirs.set(rel, info);
  }

  /** A directory's id and rights, walking from the deepest one known. */
  async #dir(session: AfpSession, mount: Mount, rel: string): Promise<DirInfo> {
    const known = mount.dirs.get(rel);
    if (known && (rel === "" || Date.now() - known.at < DIR_TTL_MS)) return known;
    if (rel === "") return { id: 2, rights: 0, at: 0 };
    const parent = await this.#dir(session, mount, parentOf(rel));
    let entry: AfpEntry;
    try {
      entry = await session.getInfo(mount.vol.id, parent.id, this.#nameFor(leafOf(rel)));
    } catch (error) {
      throw codeError(error);
    }
    if (!entry.dir) throw new YoreError(`Not a folder: ${rel}`, "ENOTDIR");
    const info = { id: entry.nodeId, rights: entry.accessRights, at: Date.now() };
    this.#remember(mount, rel, info);
    return info;
  }

  /** The id index: a record's id names its path while it is remembered. */
  #index(key: string, volume: string, cnid: number, remote: string): string {
    const id = `${PREFIX}${key}:${encodeURIComponent(volume)}:${String(cnid)}`;
    const k = `${key}\0${volume}\0${String(cnid)}`;
    this.#ids.delete(k);
    this.#ids.set(k, remote);
    if (this.#ids.size > MAX_IDS) {
      const oldest = this.#ids.keys().next().value;
      if (oldest !== undefined) this.#ids.delete(oldest);
    }
    return id;
  }

  #forgetIds(key: string, under?: string): void {
    for (const [k, remote] of this.#ids)
      if (
        k.startsWith(key + "\0") &&
        (under === undefined || remote === under || remote.startsWith(under + "/"))
      )
        this.#ids.delete(k);
  }

  #record(mac: Mac, mount: Mount, dirRel: string, entry: AfpEntry): NeighborRecord {
    const segment = segmentForMacName(entry.name);
    const rel = dirRel ? `${dirRel}/${segment}` : segment;
    const path = `/${mount.segment}/${rel}`;
    const cnid = mount.renumbered.get(entry.nodeId) ?? entry.nodeId;
    const id = this.#index(mac.key, mount.name, cnid, path);
    const createdAt = afpDateToMs(entry.created, mount.clock);
    const modifiedAt = afpDateToMs(entry.modified, mount.clock);
    const dates = {
      ...(createdAt !== null ? { createdAt } : {}),
      ...(modifiedAt !== null ? { modifiedAt } : {}),
    };
    if (entry.dir) {
      this.#remember(mount, rel, { id: entry.nodeId, rights: entry.accessRights, at: Date.now() });
      return {
        id,
        name: segment,
        path,
        type: "folder",
        count: entry.offspring,
        ...dates,
        ...(entry.attributes & ATTR.invisible ? { hidden: true } : {}),
      };
    }
    const fields = finderFields(entry.finderInfo);
    const hidden =
      !!(entry.attributes & ATTR.invisible) || !!(fields.finderFlags & FINDER_INVISIBLE);
    const typed =
      /^[\x20-\x7e]{4}$/.test(fields.macType) && /^[\x20-\x7e]{4}$/.test(fields.macCreator);
    return {
      id,
      name: segment,
      path,
      type: "file",
      size: entry.dataLength,
      mime: mimeForMacFile(segment, typed ? fields.macType : ""),
      ...dates,
      ...(typed ? { macType: fields.macType, macCreator: fields.macCreator } : {}),
      finderFlags: fields.finderFlags,
      ...(entry.rsrcLength > 0 ? { forkLengths: { rsrc: entry.rsrcLength } } : {}),
      ...(hidden ? { hidden: true } : {}),
    };
  }

  async list(id: string, remote: string): Promise<NeighborRecord[]> {
    const { mac, session, mount, rel } = this.#where(id, remote);
    const cached = mount.listings.get(rel);
    // That nothing is there is always asked again: whoever hears it may remove
    // the folder.
    if (cached?.records.length && Date.now() - cached.at < DIR_TTL_MS) {
      dbg("mac", id, "list cached", remote, cached.records.length);
      return cached.records;
    }
    const dir = await this.#dir(session, mount, rel);
    const records: NeighborRecord[] = [];
    let start = 1;
    for (;;) {
      let page: AfpEntry[];
      try {
        page = await session.enumerate(mount.vol.id, dir.id, start, PAGE);
      } catch (error) {
        throw codeError(error);
      }
      if (!page.length) break;
      for (const entry of page) {
        if (records.length >= MAX_LISTING) break;
        records.push(this.#record(mac, mount, rel, entry));
      }
      if (records.length >= MAX_LISTING) {
        dbg("mac", id, "listing cut", remote, `at ${String(MAX_LISTING)} entries`);
        break;
      }
      start += page.length;
    }
    if (mount.listings.size >= MAX_DIRS) {
      const oldest = mount.listings.keys().next().value;
      if (oldest !== undefined) mount.listings.delete(oldest);
    }
    mount.listings.set(rel, { at: Date.now(), records });
    dbg("mac", id, "list", remote, records.length);
    return records;
  }

  async stat(id: string, remote: string): Promise<NeighborRecord | null> {
    let where: Where;
    try {
      where = this.#where(id, remote);
    } catch {
      return null;
    }
    const { mac, session, mount, rel } = where;
    if (!rel) return null; // the volume's own folder is the composite's
    try {
      const parent = await this.#dir(session, mount, parentOf(rel));
      const entry = await session.getInfo(mount.vol.id, parent.id, this.#nameFor(leafOf(rel)));
      return this.#record(mac, mount, parentOf(rel), entry);
    } catch (error) {
      if (codeError(error).code === "ENOENT" || codeError(error).code === "EINVAL") return null;
      throw codeError(error);
    }
  }

  /** Writable: the volume is not read-only and the session may make changes
   *  in the containing folder, as last seen. Unknown: not writable. */
  isWritablePath(remote: string, id: string): boolean {
    let where: Where;
    try {
      where = this.#where(id, remote);
    } catch {
      return false;
    }
    const { mount, rel } = where;
    if (mount.vol.readOnly || !rel) return false;
    const parent = mount.dirs.get(parentOf(rel));
    return !!parent && (userAccess(parent.rights) & USER_ACCESS.write) !== 0;
  }

  #invalidate(mount: Mount, rel: string): void {
    mount.listings.delete(parentOf(rel));
    mount.listings.delete(rel);
    for (const key of mount.dirs.keys())
      if (key && (key === rel || key.startsWith(rel + "/"))) mount.dirs.delete(key);
  }

  /** A fork open for reading, closed after FORK_IDLE_MS unused. */
  async #openFork(
    mac: Mac,
    session: AfpSession,
    mount: Mount,
    rel: string,
    rsrc: boolean,
  ): Promise<{ open: OpenFork; length: number; close: () => Promise<void> }> {
    if (mac.forks.size >= MAX_OPEN_FORKS)
      throw new YoreError(`Too many files are open on ${nameOf(mac)}.`, "EMFILE");
    const parent = await this.#dir(session, mount, parentOf(rel));
    let opened: { fork: number; length: number };
    try {
      opened = await session.forkOpen(
        mount.vol.id,
        parent.id,
        this.#nameFor(leafOf(rel)),
        rsrc,
        ACCESS.read,
      );
    } catch (error) {
      throw codeError(error);
    }
    const open: OpenFork = { fork: opened.fork, timer: null, closed: false, touch: () => {} };
    mac.forks.add(open);
    dbg(
      "mac",
      mac.key,
      "fork open",
      rel,
      rsrc ? "rsrc" : "data",
      opened.length,
      `${String(mac.forks.size)} open`,
    );
    const close = async () => {
      if (open.closed) return;
      open.closed = true;
      if (open.timer !== null) this.#timers.clearTimeout(open.timer);
      mac.forks.delete(open);
      await session.forkClose(open.fork).catch(() => {});
      dbg("mac", mac.key, "fork closed", rel, `${String(mac.forks.size)} open`);
    };
    const idle = () => {
      if (open.timer !== null) this.#timers.clearTimeout(open.timer);
      open.timer = this.#timers.setTimeout(() => void close(), FORK_IDLE_MS);
    };
    open.touch = idle;
    idle();
    return { open, length: opened.length, close };
  }

  async openReadSource(id: string, remote: string): Promise<NeighborReadSource> {
    const { mac, session, mount, rel } = this.#where(id, remote);
    const { open, length, close } = await this.#openFork(mac, session, mount, rel, false);
    return {
      size: length,
      async read(offset: number, want: number) {
        if (open.closed) throw new YoreError("The file was closed.", "EBADF");
        open.touch();
        const end = Math.min(length, Math.max(0, offset) + Math.max(0, want));
        const parts: Uint8Array[] = [];
        let at = Math.max(0, offset);
        while (at < end) {
          let bytes: Uint8Array;
          try {
            bytes = await session.forkRead(open.fork, at, Math.min(MAX_TRANSFER, end - at));
          } catch (error) {
            throw codeError(error);
          }
          if (!bytes.length) break;
          parts.push(bytes.subarray(0, end - at));
          at += bytes.length;
        }
        if (parts.length === 1 && parts[0]) return parts[0];
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let o = 0;
        for (const p of parts) {
          out.set(p, o);
          o += p.length;
        }
        return out;
      },
      close,
    };
  }

  async readBlob(id: string, remote: string): Promise<Blob> {
    const source = await this.openReadSource(id, remote);
    // The size is the Mac's word, so it is looked at before anything is read.
    if (source.size > MAX_FAR_BYTES) {
      await source.close();
      throw new YoreError(`${remote} is too large to copy this way (over 1 GB)`, "EFBIG");
    }
    const parts: BlobPart[] = [];
    await pour(source, (bytes) => {
      parts.push(bytes);
      return Promise.resolve();
    });
    return new Blob(parts, { type: mimeForName(remote) });
  }

  async readFork(id: string, remote: string, name: string): Promise<Blob | null> {
    if (name !== "rsrc") return null;
    const { mac, session, mount, rel } = this.#where(id, remote);
    const { open, length, close } = await this.#openFork(mac, session, mount, rel, true);
    try {
      if (length === 0) return null;
      if (length > MAX_RSRC)
        throw new YoreError(`The resource fork of ${remote} is larger than 16 MB.`, "EFBIG");
      const parts: BlobPart[] = [];
      const source = {
        size: length,
        read: (at: number, count: number) =>
          session.forkRead(open.fork, at, Math.min(MAX_TRANSFER, count)),
        close,
      };
      await pour(source, (bytes) => {
        parts.push(bytes);
        return Promise.resolve();
      });
      return new Blob(parts);
    } catch (error) {
      throw codeError(error);
    } finally {
      await close();
    }
  }

  /** A fork open for writing, in WRITE_CHUNK pieces. */
  async #forkWriter(
    session: AfpSession,
    mount: Mount,
    dirId: number,
    name: string,
    rsrc: boolean,
  ): Promise<OpenedFile> {
    const { fork } = await session.forkOpen(mount.vol.id, dirId, name, rsrc, ACCESS.readWrite);
    return {
      async write(offset, bytes) {
        if (offset + bytes.length > MAX_FILE) throw tooLarge();
        for (let at = 0; at < bytes.length; ) {
          const chunk = bytes.slice(at, at + WRITE_CHUNK);
          const end = (await session.forkWrite(fork, offset + at, chunk)) - offset;
          // (One that says it took more would leave a gap that nobody sees.)
          if (end <= at || end > at + chunk.length)
            throw new YoreError("The Mac stopped taking the file.", "EIO");
          at = end;
        }
      },
      setLength: (size) => session.forkSetLength(fork, size),
      async close() {
        try {
          // A Mac may say only now that it had no room.
          await session.forkFlush(fork).catch((error: unknown) => {
            if (!isStatus(error, AFP_ERR.callNotSupported)) throw error;
          });
        } catch (error) {
          await session.forkClose(fork).catch(() => {});
          throw error;
        }
        await session.forkClose(fork);
      },
    };
  }

  /** Writes a file there: each piece is kept, or refused, as it is written. One
   *  that takes another's place keeps what the Mac had of that one besides its
   *  data: its resource fork, its Finder info, its age, and here its id. */
  async #openWriter(
    id: string,
    remote: string,
    { append, size, record }: PieceWriterAsk,
  ): Promise<PieceWriter> {
    const { mac, session, mount, rel } = this.#where(id, remote);
    const volume = mount.vol.id;
    const name = this.#nameFor(leafOf(rel));
    const forks = record.forks as Record<string, unknown> | undefined;
    const rsrc = forks?.rsrc instanceof Blob ? forks.rsrc : null;
    if ((size ?? 0) > MAX_FILE || (rsrc?.size ?? 0) > MAX_FILE) throw tooLarge();
    if ((size ?? 0) + (rsrc?.size ?? 0) > mount.vol.bytesFree)
      throw new YoreError(`There is not enough room on “${mount.segment}”.`, "ENOSPC");
    const dir = (await this.#dir(session, mount, parentOf(rel))).id;
    const info = (item: string) => fileInfo(session, volume, dir, item);
    const open = (item: string, resource: boolean) =>
      this.#forkWriter(session, mount, dir, item, resource);

    /** The resource fork of `to`, a new file: the one that is sent, or the old
     *  file's. */
    const giveFork = async (to: string, old: AfpEntry | null): Promise<void> => {
      const from = !rsrc && old && old.rsrcLength > 0 ? old : null;
      const length = rsrc?.size ?? from?.rsrcLength ?? 0;
      if (length === 0) return;
      const fork = await open(to, true);
      try {
        if (rsrc) {
          await pour(rsrc, (bytes, at) => fork.write(at, bytes));
        } else {
          const { fork: had } = await session.forkOpen(volume, dir, name, true, ACCESS.read);
          const source = {
            size: length,
            read: (at: number, count: number) =>
              session.forkRead(had, at, Math.min(count, MAX_TRANSFER)),
            close: () => session.forkClose(had).catch(() => {}),
          };
          await pour(source, (bytes, at) => fork.write(at, bytes));
        }
      } catch (error) {
        await fork.close().catch(() => {});
        throw error;
      }
      await fork.close();
      if ((await info(to))?.rsrcLength !== length)
        throw new YoreError(`The resource fork of ${remote} did not arrive whole.`, "EIO");
    };

    const had = await info(name).catch((error: unknown) => {
      throw codeError(error);
    });
    const files: FilesThere = {
      ...itemsOf(session, volume, dir),
      isEmpty: async (item) => ((await info(item))?.rsrcLength ?? 0) === 0,
      async open(item, how) {
        if (how === "there") return open(item, false);
        await session.createFile(volume, dir, item);
        try {
          return await open(item, false);
        } catch (error) {
          await session.deleteItem(volume, dir, item).catch(() => {});
          throw error;
        }
      },
      async dress(item) {
        if (rsrc || had) await giveFork(item, had);
        // Type and creator: the record's own (a Mac file coming back), else what
        // the Mac had, else the extension's (a text file opens in SimpleText).
        const { macType, macCreator, finderFlags, type } = record;
        const codes =
          typeof macType === "string" && typeof macCreator === "string"
            ? { macType, macCreator }
            : had
              ? null
              : typeCreatorFor(leafOf(rel), null, typeof type === "string" ? type : "");
        const flags = typeof finderFlags === "number" ? finderFlags & ~0x0100 : undefined;
        if (!codes && flags === undefined && !had) return;
        const finderInfo = withFinderFields(had?.finderInfo ?? new Uint8Array(32), {
          ...codes,
          ...(flags !== undefined ? { finderFlags: flags } : {}),
        });
        await session.setInfo(volume, dir, item, {
          finderInfo,
          ...(had ? { created: had.created } : {}),
        });
      },
    };
    /** What the Mac says of it, and nothing that was known of it before. */
    const told = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        throw codeError(error);
      } finally {
        this.#invalidate(mount, rel);
      }
    };
    const place = { volume: volumeKey(mac, mount.name), folder: parentOf(rel) };
    const names = namesBeside(name, undefined, MAC_NAME_MAX);
    const writer = await told(() => writeThere(files, name, append, names, place));
    return {
      get size() {
        return writer.size;
      },
      write: (bytes) => told(() => writer.write(bytes)),
      truncate: (to) => told(async () => writer.truncate?.(to)),
      finish: () =>
        told(async () => {
          await writer.finish();
          // A new file in the old one's place is the same one here.
          const now = had && (await info(name));
          if (now && now.nodeId !== had.nodeId)
            mount.renumbered.set(now.nodeId, mount.renumbered.get(had.nodeId) ?? had.nodeId);
          this.#invalidate(mount, rel);
          dbg("mac", id, "wrote", remote, writer.size, rsrc ? `rsrc ${String(rsrc.size)}` : "");
          const after = await this.stat(id, remote);
          if (!after) throw new YoreError(`${remote} is not there after writing it.`, "EIO");
          return after;
        }),
      drop: () => told(() => writer.drop()),
    };
  }

  async write(id: string, remote: string, record: object): Promise<NeighborRecord> {
    const rec = record as Record<string, unknown>;
    if (rec.type === "folder") {
      const made = await this.mkdir(id, remote);
      if (!made) throw new YoreError(`Could not make ${remote}`, "EIO");
      return made;
    }
    const data = await recordBytes(rec);
    const ask = { append: false, size: data.size, record: rec };
    return (await writeWhole(await this.#openWriter(id, remote, ask), data)) as NeighborRecord;
  }

  /** Whether a patch's data is what the file already holds (compared only
   *  up to SAME_DATA_MAX bytes; larger is assumed changed). */
  async #sameData(
    id: string,
    remote: string,
    current: NeighborRecord,
    partial: Record<string, unknown>,
  ): Promise<boolean> {
    const next = await recordBytes(partial);
    if (next.size !== current.size || next.size > SAME_DATA_MAX) return false;
    const had = new Uint8Array(await (await this.readBlob(id, remote)).arrayBuffer());
    const now = new Uint8Array(await next.arrayBuffer());
    return had.length === now.length && had.every((b, i) => b === now[i]);
  }

  async mkdir(id: string, remote: string): Promise<NeighborRecord | null> {
    const { session, mount, rel } = this.#where(id, remote);
    const parent = await this.#dir(session, mount, parentOf(rel));
    try {
      await session.createDir(mount.vol.id, parent.id, this.#nameFor(leafOf(rel)));
    } catch (error) {
      if (!isStatus(error, AFP_ERR.objectExists)) throw codeError(error);
    } finally {
      this.#invalidate(mount, rel);
    }
    return this.stat(id, remote);
  }

  async patch(id: string, remote: string, partial: object): Promise<NeighborRecord | null> {
    const p = partial as Record<string, unknown>;
    if (p.blob instanceof Blob || Array.isArray(p.blobs) || typeof p.body === "string" || p.forks) {
      const current = await this.stat(id, remote);
      if (!current) throw new YoreError(`No such file: ${remote}`, "ENOENT");
      // An editor saves on close whether or not anything changed (Text
      // does): the same bytes are not sent to the Mac again.
      if (!p.forks && (await this.#sameData(id, remote, current, p))) {
        dbg("mac", id, "unchanged, not rewritten", remote);
        return current;
      }
      return this.write(id, remote, { ...current, ...p });
    }
    const { session, mount, rel } = this.#where(id, remote);
    if (
      typeof p.macType === "string" ||
      typeof p.macCreator === "string" ||
      typeof p.finderFlags === "number"
    ) {
      const parent = await this.#dir(session, mount, parentOf(rel));
      const name = this.#nameFor(leafOf(rel));
      try {
        const entry = await session.getInfo(mount.vol.id, parent.id, name);
        const info = withFinderFields(entry.finderInfo, {
          ...(typeof p.macType === "string" ? { macType: p.macType } : {}),
          ...(typeof p.macCreator === "string" ? { macCreator: p.macCreator } : {}),
          ...(typeof p.finderFlags === "number" ? { finderFlags: p.finderFlags } : {}),
        });
        await session.setInfo(mount.vol.id, parent.id, name, { finderInfo: info });
      } catch (error) {
        throw codeError(error);
      } finally {
        this.#invalidate(mount, rel);
      }
    }
    // Anything else (a Yore-only field) has nowhere to live on a Mac.
    return this.stat(id, remote);
  }

  async move(id: string, srcRemote: string, dstRemote: string): Promise<NeighborRecord | null> {
    const src = this.#where(id, srcRemote);
    const dst = this.#where(id, dstRemote);
    if (src.mount !== dst.mount)
      throw new YoreError("Moving between a Mac's volumes is a copy.", "EXDEV");
    const { session, mount } = src;
    const fromDir = await this.#dir(session, mount, parentOf(src.rel));
    const toDir = await this.#dir(session, mount, parentOf(dst.rel));
    const name = this.#nameFor(leafOf(src.rel));
    const newName = this.#nameFor(leafOf(dst.rel));
    try {
      if (fromDir.id === toDir.id) {
        if (name !== newName) await session.renameItem(mount.vol.id, fromDir.id, name, newName);
      } else
        await session.move(
          mount.vol.id,
          fromDir.id,
          name,
          toDir.id,
          newName === name ? "" : newName,
        );
    } catch (error) {
      throw codeError(error);
    } finally {
      this.#invalidate(mount, src.rel);
      this.#invalidate(mount, dst.rel);
      this.#forgetIds(src.mac.key, srcRemote);
    }
    dbg("mac", id, "moved", srcRemote, "→", dstRemote);
    return this.stat(id, dstRemote);
  }

  async remove(id: string, remote: string): Promise<void> {
    const { session, mount, rel, mac } = this.#where(id, remote);
    const parent = await this.#dir(session, mount, parentOf(rel));
    const name = this.#nameFor(leafOf(rel));
    let budget = MAX_DELETE;
    // A folder's contents go first (depth first, bounded): a Finder asks
    // before a folder goes to the Trash, and Filer does the same.
    const empty = async (dirId: number, depth: number): Promise<void> => {
      if (depth > 32) throw new YoreError("The folder is nested too deeply to delete.", "EBUSY");
      for (;;) {
        const page = await session.enumerate(mount.vol.id, dirId, 1, PAGE);
        if (!page.length) return;
        for (const entry of page) {
          if (--budget < 0)
            throw new YoreError(
              `The folder holds more than ${String(MAX_DELETE)} items; delete it on the Mac.`,
              "EBUSY",
            );
          if (entry.dir) await empty(entry.nodeId, depth + 1);
          await session.deleteItem(mount.vol.id, dirId, entry.name);
        }
      }
    };
    try {
      try {
        await session.deleteItem(mount.vol.id, parent.id, name);
      } catch (error) {
        if (!isStatus(error, AFP_ERR.dirNotEmpty)) throw error;
        const entry = await session.getInfo(mount.vol.id, parent.id, name);
        await empty(entry.nodeId, 0);
        await session.deleteItem(mount.vol.id, parent.id, name);
      }
    } catch (error) {
      throw codeError(error);
    } finally {
      this.#invalidate(mount, rel);
      this.#forgetIds(mac.key, remote);
    }
    dbg("mac", id, "removed", remote);
  }

  /** What the debug dump shows. Never a credential. */
  dump(): unknown {
    return [...this.#macs.values()].map((mac) => ({
      key: mac.key,
      name: nameOf(mac),
      afp: mac.afp,
      workstation: mac.workstation,
      missed: mac.missed,
      state: mac.state,
      message: mac.message,
      info: mac.info,
      session: mac.session ? { handle: mac.session.handle, ...mac.session.depth } : null,
      volumes: mac.volumes.map((v) => v.name),
      mounts: [...mac.mounts.values()].map((m) => ({
        name: m.name,
        id: m.vol.id,
        readOnly: m.vol.readOnly,
        dirs: m.dirs.size,
        listings: m.listings.size,
      })),
      openForks: mac.forks.size,
    }));
  }

  // ── The source ─────────────────────────────────────────────────────

  #makeSource(): NeighborSource {
    const parse = (id: string): { host: string; remote: string } | null => {
      if (!id.startsWith(PREFIX)) return null;
      const rest = id.slice(PREFIX.length);
      const colon = rest.indexOf(":");
      if (colon < 0) return null;
      const host = rest.slice(0, colon);
      const tail = rest.slice(colon + 1);
      if (tail === "") return { host, remote: "/" };
      if (tail.startsWith("~")) {
        try {
          return { host, remote: decodeURIComponent(tail.slice(1)) };
        } catch {
          return null;
        }
      }
      const sep = tail.lastIndexOf(":");
      if (sep < 0) return null;
      let volume: string;
      try {
        volume = decodeURIComponent(tail.slice(0, sep));
      } catch {
        return null;
      }
      const cnid = tail.slice(sep + 1);
      if (cnid === "2") return { host, remote: "/" + segmentForMacName(volume) };
      const remote = this.#ids.get(`${host}\0${volume}\0${cnid}`);
      return remote ? { host, remote } : null;
    };
    return {
      id: "appletalk",
      idPrefix: PREFIX,
      idFor: (host, remote) => {
        if (!remote || remote === "/") return `${PREFIX}${host}:`;
        const mac = this.#macs.get(host);
        const { volume, rel } = splitRemote(remote);
        const mount = mac && [...mac.mounts.values()].find((m) => m.segment === volume);
        if (mount && !rel) return `${PREFIX}${host}:${encodeURIComponent(mount.name)}:2`;
        for (const [k, path] of this.#ids)
          if (path === remote && k.startsWith(host + "\0")) {
            const [, vol = "", cnid = ""] = k.split("\0");
            return `${PREFIX}${host}:${encodeURIComponent(vol)}:${cnid}`;
          }
        return `${PREFIX}${host}:~${encodeURIComponent(remote)}`;
      },
      parseId: parse,
      hosts: () => this.hosts(),
      browse: () => {
        if (this.#station && Date.now() - this.#lastRound >= BROWSE_MIN_MS) void this.refresh();
      },
      onChange: (listener) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
      },
      onNotice: (listener) => {
        this.#noticeListeners.add(listener);
        return () => this.#noticeListeners.delete(listener);
      },
      connect: (host, creds) => this.connect(host, creds),
      disconnect: (host) => this.disconnect(host),
      volumes: (host) => this.volumes(host),
      mountVolume: (host, volume, password) => this.mountVolume(host, volume, password),
      unmountVolume: (host, volume) => this.unmountVolume(host, volume),
      fs: {
        list: (host, remote) => this.list(host, remote),
        stat: (host, remote) => this.stat(host, remote),
        readBlob: (host, remote) => this.readBlob(host, remote),
        openReadSource: (host, remote) => this.openReadSource(host, remote),
        readFork: (host, remote, name) => this.readFork(host, remote, name),
        write: (host, remote, record) => this.write(host, remote, record),
        openWriter: (host, remote, ask) => this.#openWriter(host, remote, ask),
        mkdir: (host, remote) => this.mkdir(host, remote),
        patch: (host, remote, partial) => this.patch(host, remote, partial),
        move: (host, src, dst) => this.move(host, src, dst),
        remove: (host, remote) => this.remove(host, remote),
        isWritablePath: (remote, host) => this.isWritablePath(remote, host),
        // An editor saving a Mac's file in place, a rename by id: the path
        // the id names now (the id index), with the path calls' checks.
        writesById: true,
      },
    };
  }
}
