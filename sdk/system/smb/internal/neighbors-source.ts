// SMB / Windows / Samba neighbor source for Filer ▸ Neighbors:
// implements NeighborSource (id: "smb", idPrefix: "smb:") so any Windows,
// Linux/Samba, or macOS guest on Yore's virtual LAN appears automatically in
// /Neighbors, with zero guest-OS detection and zero VM puppeteering.
//
// Discovery combines three standard SMB/NetBIOS signals:
//   1. Passive UDP :138 CIFS Browser HostAnnouncement / LocalMasterAnnouncement.
//   2. Active UDP :137 NBSTAT Node Status queries to learned guest IPv4s
//      (vnet.getPortAddrs). If a guest answers NBSTAT without a <20> File
//      Server name and TCP :445/:139 refuse, it appears with File Sharing Off
//      guidance (`headline` + `steps`).
//   3. Optional TCP :445 negotiate-only probe for guests with NetBIOS disabled
//      (e.g., Linux running Samba with `disable netbios = yes` or modern Windows).

import { shownName } from "../../../std/shown-name.ts";
import { YoreError } from "../../../std/errors.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { contentBlob } from "../../files/internal/record-content.ts";
import { contentOf } from "../../files/internal/written-content.ts";
import { writeWhole, type PieceWriter } from "../../files/internal/piece-writer.ts";
import {
  namesBeside,
  putRightNotice,
  restoreThere,
  writeThere,
  type FilesThere,
} from "../../neighbors/internal/replace.ts";
import type {
  NeighborCredentials,
  NeighborHost,
  NeighborHostFs,
  NeighborReadSource,
  NeighborRecord,
  NeighborSource,
  NeighborSourceConnect,
  NeighborSourceMount,
  NeighborVolume,
} from "../../neighbors/internal/sources.ts";
import { NTSTATUS } from "./types.ts";
import { buildNbstatRequest, NB_SUFFIX, parseNbstatResponse, SV_TYPE } from "./netbios.ts";
import { STYPE, type RpcShareInfo } from "./rpc.ts";
import { SmbStatusError, type SmbFileStat } from "./shares.ts";
import {
  connectSmbClient,
  type SmbByteStream,
  type SmbClientSession,
  type SmbCredentials,
  type SmbShareClient,
  readWhole,
} from "./smb-client.ts";
import type { BrowserAnnouncementEvent } from "./server-dispatch.ts";
import { dbg, listSelf } from "./debug.ts";

export interface SmbDiscoveryTransport {
  /** Learned IPv4 addresses of attached guest ports on the virtual LAN. */
  guestIpv4s(): readonly string[];
  /** Own gateway IPv4 (excluded unless `listSelf()` is enabled for loopback testing). */
  selfIp(): string | null;
  /** Additional local server names (own computer name + YoreNet Peer Gateway names) to exclude. */
  ownNames(): ReadonlySet<string>;
  /** Open a TCP connection to a guest on the virtual LAN. */
  connectTcp(host: string, port: number): Promise<SmbByteStream>;
  /** Send one unicast UDP datagram and wait for the first reply within timeoutMs. */
  udpRoundTrip(
    host: string,
    port: number,
    data: Uint8Array,
    timeoutMs: number,
  ): Promise<Uint8Array | null>;
}

interface DiscoveredHost {
  readonly id: string; // IPv4 address (stable while guest holds lease)
  name: string;
  ip: string;
  workgroup: string;
  comment: string;
  hasFileServer: boolean;
  lastSeenMs: number;
}

interface ActiveHostSession {
  readonly hostId: string;
  readonly session: SmbClientSession;
  readonly shares: readonly RpcShareInfo[];
  readonly mounted: Map<string, { readonly share: SmbShareClient; readonly readOnly: boolean }>;
}

/** What a server's refusal means to the one who writes. Windows 95, 98 and ME say
 *  it with a DOS error (its class in the low byte, its code in the high word). */
const CODES: Readonly<Record<number, string>> = {
  [NTSTATUS.DISK_FULL]: "ENOSPC",
  0x00700001: "ENOSPC", // ERRDOS, ERROR_DISK_FULL
  0x00270003: "ENOSPC", // ERRHRD, ERRdiskfull
  [NTSTATUS.ACCESS_DENIED]: "EACCES",
  0x00050001: "EACCES", // ERRDOS, ERRnoaccess
  [NTSTATUS.MEDIA_WRITE_PROTECTED]: "EROFS",
  0x00130003: "EROFS", // ERRHRD, ERRnowrite
  [NTSTATUS.SHARING_VIOLATION]: "EBUSY",
  0x00200001: "EBUSY", // ERRDOS, ERRbadshare
  [NTSTATUS.OBJECT_NAME_COLLISION]: "EEXIST",
  0x00500001: "EEXIST", // ERRDOS, ERRfilexists
  [NTSTATUS.OBJECT_NAME_NOT_FOUND]: "ENOENT",
  [NTSTATUS.OBJECT_PATH_NOT_FOUND]: "ENOENT",
  [NTSTATUS.OBJECT_NAME_INVALID]: "EINVAL",
  [NTSTATUS.FILE_IS_A_DIRECTORY]: "EISDIR",
};

/** `work`, with a server's refusal as an error that says what it is. */
const coded = <T>(work: Promise<T>): Promise<T> =>
  work.catch((error: unknown) => {
    if (error instanceof SmbStatusError)
      throw new YoreError(error.message, CODES[error.status] ?? "EIO");
    throw error;
  });

/** What is done with the files of a share, by path; `seen` hears of each that
 *  is looked at. */
const filesOf = (
  share: SmbShareClient,
  mtimeMs?: number,
  seen?: (path: string, stat: SmbFileStat | null) => void,
): FilesThere => ({
  async size(path) {
    const stat = await share.stat(path);
    seen?.(path, stat);
    if (stat?.isDir) throw new YoreError(`${path} is a folder`, "EISDIR");
    return stat?.size ?? null;
  },
  open: (path, how) => share.openWriter(path, how, { mtimeMs }),
  remove: (path) => share.remove(path),
  rename: (from, to) => coded(share.renameBack(from, to)),
  ...(share.oneStepReplace
    ? { replace: (made: string, path: string) => share.rename(made, path, true) }
    : {}),
});

const HOST_TTL_MS = 120_000;
const PROBE_TIMEOUT_MS = 1200;

/**
 * SMB NeighborSource registered with `registerNeighborSource()` while the
 * SMB service is active.
 */
export class SmbNeighbors implements NeighborSource {
  readonly id = "smb";
  readonly idPrefix = "smb:";

  readonly #transport: SmbDiscoveryTransport;
  readonly #hosts = new Map<string, DiscoveredHost>();
  readonly #sessions = new Map<string, ActiveHostSession>();
  readonly #changeListeners = new Set<(host?: string) => void>();
  readonly #noticeListeners = new Set<(text: string) => void>();
  #probing = false;
  #lastProbeMs = 0;

  constructor(transport: SmbDiscoveryTransport) {
    this.#transport = transport;
  }

  /** Record a passive UDP :138 CIFS Browser announcement from the LAN. */
  recordAnnouncement(ev: BrowserAnnouncementEvent): void {
    const selfIp = this.#transport.selfIp();
    if (!listSelf() && selfIp && ev.ip === selfIp) return;
    const upper = ev.serverName.trim().toUpperCase();
    if (!upper) return;
    if (!listSelf() && this.#transport.ownNames().has(upper)) return;

    const hasServer = (ev.serverType & SV_TYPE.SERVER) !== 0;
    const name = shownName(ev.serverName) || ev.ip;
    const existing = this.#hosts.get(ev.ip);
    const changed = !existing || existing.name !== name || existing.hasFileServer !== hasServer;
    this.#hosts.set(ev.ip, {
      id: ev.ip,
      name,
      ip: ev.ip,
      workgroup: ev.workgroup,
      comment: ev.comment,
      hasFileServer: hasServer,
      lastSeenMs: Date.now(),
    });
    if (changed) this.#emitChange();
  }

  /** Trigger an active NBSTAT + TCP :445 discovery sweep over learned guest IPs. */
  browse(): void {
    const now = Date.now();
    if (this.#probing || now - this.#lastProbeMs < 1500) return;
    this.#probing = true;
    this.#lastProbeMs = now;
    void this.#sweep().finally(() => {
      this.#probing = false;
    });
  }

  async #sweep(): Promise<void> {
    const selfIp = this.#transport.selfIp();
    const candidates = new Set<string>(this.#transport.guestIpv4s());
    if (listSelf() && selfIp) candidates.add(selfIp);
    const ownNames = this.#transport.ownNames();
    let changed = false;

    for (const ip of candidates) {
      if (!listSelf() && selfIp && ip === selfIp) continue;
      // 1. Try NBSTAT (UDP :137)
      const trnId = (Math.floor(Math.random() * 0x7fff) + 1) & 0xffff;
      const nbReply = await this.#transport
        .udpRoundTrip(ip, 137, buildNbstatRequest(trnId), PROBE_TIMEOUT_MS)
        .catch(() => null);
      const nb = nbReply ? parseNbstatResponse(nbReply) : null;

      if (nb && nb.entries.length > 0) {
        const fileSrv = nb.entries.find(
          (e) => !e.group && e.active && e.suffix === NB_SUFFIX.FILE_SERVER,
        );
        const ws = nb.entries.find(
          (e) => !e.group && e.active && e.suffix === NB_SUFFIX.WORKSTATION,
        );
        const wg = nb.entries.find(
          (e) => e.group && e.active && e.suffix === NB_SUFFIX.WORKSTATION,
        );
        const hostName = shownName(fileSrv?.name ?? ws?.name) || ip;
        if (!listSelf() && ownNames.has(hostName.toUpperCase())) continue;

        let hasFileServer = Boolean(fileSrv);
        if (!hasFileServer) {
          hasFileServer = await this.#probeTcpPort(ip, 445);
        }
        const prev = this.#hosts.get(ip);
        if (!prev || prev.name !== hostName || prev.hasFileServer !== hasFileServer) {
          changed = true;
        }
        this.#hosts.set(ip, {
          id: ip,
          name: hostName,
          ip,
          workgroup: wg?.name ?? "WORKGROUP",
          comment: prev?.comment ?? "",
          hasFileServer,
          lastSeenMs: Date.now(),
        });
        continue;
      }

      // 2. No NBSTAT answer (e.g. Linux Samba with NetBIOS disabled): probe TCP :445
      if (await this.#probeTcpPort(ip, 445)) {
        const prev = this.#hosts.get(ip);
        const name = prev?.name ?? ip;
        if (!prev || !prev.hasFileServer) changed = true;
        this.#hosts.set(ip, {
          id: ip,
          name,
          ip,
          workgroup: prev?.workgroup ?? "WORKGROUP",
          comment: prev?.comment ?? "",
          hasFileServer: true,
          lastSeenMs: Date.now(),
        });
      }
    }

    // Expire hosts that disappeared from both LAN and recent announcements (unless connected).
    const cutoff = Date.now() - HOST_TTL_MS;
    for (const [id, h] of this.#hosts) {
      if (this.#sessions.has(id)) continue;
      if (h.lastSeenMs < cutoff && !candidates.has(id)) {
        this.#hosts.delete(id);
        changed = true;
      }
    }

    if (changed) this.#emitChange();
  }

  #probeTcpPort(ip: string, port: number): Promise<boolean> {
    // Closed whenever it is made, also when nobody waits for it any more.
    const answers = this.#transport.connectTcp(ip, port).then(
      (sock) => {
        sock.close();
        return true;
      },
      () => false,
    );
    const silent = new Promise<boolean>((resolve) => {
      setTimeout(() => {
        resolve(false);
      }, PROBE_TIMEOUT_MS);
    });
    return Promise.race([answers, silent]);
  }

  /** Close all open SMB client sessions (e.g., when vnet disables or service stops). */
  async closeAll(): Promise<void> {
    const all = [...this.#sessions.values()];
    this.#sessions.clear();
    for (const s of all) {
      for (const m of s.mounted.values()) {
        await m.share.disconnect().catch(() => {});
      }
      await s.session.close().catch(() => {});
    }
    this.#hosts.clear();
    this.#emitChange();
  }

  idFor(host: string, remote: string): string {
    const clean = remote.startsWith("/") ? remote : `/${remote}`;
    return `${this.idPrefix}${encodeURIComponent(host)}:${clean}`;
  }

  parseId(id: string): { host: string; remote: string } | null {
    if (!id.startsWith(this.idPrefix)) return null;
    const rest = id.slice(this.idPrefix.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    try {
      const host = decodeURIComponent(rest.slice(0, sep));
      const remote = rest.slice(sep + 1) || "/";
      return { host, remote };
    } catch {
      return null;
    }
  }

  hosts(): readonly NeighborHost[] {
    const out: NeighborHost[] = [];
    for (const h of this.#hosts.values()) {
      const active = this.#sessions.get(h.id);
      if (active) {
        out.push({
          id: h.id,
          name: h.name,
          icon: "px-computer",
          state: "connected",
          signIn: ["guest", "password"],
        });
      } else if (!h.hasFileServer) {
        out.push({
          id: h.id,
          name: h.name,
          icon: "px-computer",
          state: "error",
          headline: `File Sharing is off on ${h.name}.`,
          steps: [
            `On ${h.name}, open Control Panel ▸ Network (or Network and Sharing Center).`,
            "Turn on File and Printer Sharing and share at least one folder.",
            "Click Refresh in Neighbors once sharing is on.",
          ],
        });
      } else {
        out.push({
          id: h.id,
          name: h.name,
          icon: "px-computer",
          state: "available",
          signIn: ["guest", "password"],
        });
      }
    }
    return out;
  }

  onChange(listener: (host?: string) => void): () => void {
    this.#changeListeners.add(listener);
    return () => {
      this.#changeListeners.delete(listener);
    };
  }

  onNotice(listener: (text: string) => void): () => void {
    this.#noticeListeners.add(listener);
    return () => {
      this.#noticeListeners.delete(listener);
    };
  }

  #emitChange(host?: string): void {
    for (const fn of this.#changeListeners) fn(host);
  }

  async connect(hostId: string, credentials?: NeighborCredentials): Promise<NeighborSourceConnect> {
    const info = this.#hosts.get(hostId);
    if (!info) return { error: "Host is no longer on the network." };
    if (!info.hasFileServer) {
      return { error: `File Sharing is off on ${info.name}.` };
    }

    const existing = this.#sessions.get(hostId);
    if (existing) {
      await this.disconnect(hostId);
    }

    let creds: SmbCredentials;
    if (credentials && credentials.method === "password") {
      const rawUser = credentials.user ?? "";
      const slash = rawUser.indexOf("\\");
      creds = {
        kind: "user",
        user: slash >= 0 ? rawUser.slice(slash + 1) : rawUser,
        password: credentials.password ?? "",
        domain: slash >= 0 ? rawUser.slice(0, slash) : "",
      };
    } else {
      creds = { kind: "guest" };
    }

    try {
      const session = await connectSmbClient({
        host: info.ip,
        serverName: info.name,
        credentials: creds,
        connectTcp: (h, p) => this.#transport.connectTcp(h, p),
      });

      const allShares = await session.listShares();
      const diskShares = allShares.filter(
        (s) => (s.type & 0x0fffffff) === STYPE.DISKTREE && !s.name.endsWith("$"),
      );
      this.#sessions.set(hostId, {
        hostId,
        session,
        shares: diskShares,
        mounted: new Map(),
      });
      dbg(
        `client connected host=${info.name} (${info.ip}) dialect=${session.dialect} shares=${String(diskShares.length)}`,
      );
      this.#emitChange(hostId);
      return { ok: true };
    } catch (err) {
      if (
        err instanceof SmbStatusError &&
        (err.status === NTSTATUS.LOGON_FAILURE ||
          err.status === NTSTATUS.WRONG_PASSWORD ||
          err.status === NTSTATUS.ACCOUNT_RESTRICTION ||
          err.status === NTSTATUS.ACCOUNT_DISABLED ||
          err.status === NTSTATUS.LOGON_TYPE_NOT_GRANTED ||
          err.status === NTSTATUS.ACCESS_DENIED)
      ) {
        return {
          needs: "sign-in",
          methods: ["guest", "password"],
          refused: credentials ? "The username or password was not accepted." : undefined,
        };
      }
      return { error: err instanceof Error ? err.message : "Could not connect to SMB host." };
    }
  }

  async disconnect(hostId: string): Promise<void> {
    const active = this.#sessions.get(hostId);
    if (!active) return;
    this.#sessions.delete(hostId);
    for (const m of active.mounted.values()) {
      await m.share.disconnect().catch(() => {});
    }
    await active.session.close().catch(() => {});
    this.#emitChange(hostId);
  }

  volumes(hostId: string): Promise<readonly NeighborVolume[]> {
    const active = this.#sessions.get(hostId);
    if (!active) return Promise.resolve([]);
    return Promise.resolve(
      active.shares.map((s) => ({
        id: s.name,
        name: s.name,
        icon: "px-folder",
        mounted: active.mounted.has(s.name),
      })),
    );
  }

  async mountVolume(
    hostId: string,
    volumeId: string,
    password?: string,
  ): Promise<NeighborSourceMount> {
    const active = this.#sessions.get(hostId);
    if (!active) return { error: "Not connected to host." };
    if (active.mounted.has(volumeId)) return { ok: true };

    try {
      const share = await active.session.connectShare(volumeId, password);
      const volume = this.#volumeKey(hostId, volumeId);
      const right = await restoreThere(
        volume,
        () => Promise.resolve(filesOf(share)),
        (path) => namesBeside(path, "\\"),
      );
      active.mounted.set(volumeId, { share, readOnly: false });
      this.#emitChange(hostId);
      for (const file of right)
        for (const fn of this.#noticeListeners)
          fn(putRightNotice(file, (path) => path.replaceAll("\\", "/")));
      return { ok: true };
    } catch (err) {
      if (
        err instanceof SmbStatusError &&
        (err.status === NTSTATUS.LOGON_FAILURE || err.status === NTSTATUS.ACCESS_DENIED)
      ) {
        return {
          needs: "password",
          refused: password !== undefined ? "That share password was not accepted." : undefined,
          message: `Enter the password for “${volumeId}”.`,
        };
      }
      return { error: err instanceof Error ? err.message : `Could not mount ${volumeId}.` };
    }
  }

  async unmountVolume(hostId: string, volumeId: string): Promise<void> {
    const active = this.#sessions.get(hostId);
    if (!active) return;
    const m = active.mounted.get(volumeId);
    if (!m) return;
    active.mounted.delete(volumeId);
    await m.share.disconnect().catch(() => {});
    this.#emitChange(hostId);
  }

  /** One disk there, also when its computer has another address the next time. */
  #volumeKey(hostId: string, share: string): string {
    return `smb:${(this.#hosts.get(hostId)?.name ?? hostId).toUpperCase()}:${share}`;
  }

  #resolveSharePath(
    hostId: string,
    remote: string,
  ): { readonly share: SmbShareClient; readonly shareName: string; readonly relPath: string } {
    const active = this.#sessions.get(hostId);
    if (!active) throw new YoreError("Host is not connected", "ENOENT");
    const segs = remote.replace(/^\/+/, "").split("/").filter(Boolean);
    // There it parts folders, so the name would be another file's.
    if (remote.includes("\\"))
      throw new YoreError(
        `That computer cannot have a file named “${segs.at(-1) ?? ""}”`,
        "EINVAL",
      );
    const shareName = segs[0] ?? "";
    const m = active.mounted.get(shareName);
    if (!m) throw new YoreError(`Share ${shareName} is not mounted`, "ENOENT");
    return { share: m.share, shareName, relPath: segs.slice(1).join("\\") };
  }

  #toRecord(
    hostId: string,
    shareName: string,
    parentRemote: string,
    st: SmbFileStat,
  ): NeighborRecord {
    const base = parentRemote === "/" ? `/${shareName}` : parentRemote;
    const path = `${base}/${st.name}`;
    return {
      id: this.idFor(hostId, path),
      name: st.name,
      path,
      parent: base,
      type: st.isDir ? "folder" : "file",
      size: st.isDir ? 0 : st.size,
      modifiedAt: st.modifiedMs,
      createdAt: st.createdMs,
      ...(st.isDir ? {} : { mime: mimeForName(st.name) }),
    };
  }

  /** Writes a file there: each piece is kept, or refused, as it is written. */
  async #openWriter(
    hostId: string,
    remote: string,
    append: boolean,
    record: object,
  ): Promise<PieceWriter> {
    const { share, shareName, relPath } = this.#resolveSharePath(hostId, remote);
    const { modifiedAt } = record as { modifiedAt?: unknown };
    const mtimeMs = typeof modifiedAt === "number" ? modifiedAt : undefined;
    const names = namesBeside(relPath, "\\");
    /** What was seen last of the file beside its place, and of the one at it. */
    const seen: { made: SmbFileStat | null; there: SmbFileStat | null } = {
      made: null,
      there: null,
    };
    const files = filesOf(share, mtimeMs, (path, stat) => {
      if (path === names.made) seen.made = stat;
      else if (path === relPath) seen.there = stat;
    });
    const place = { volume: this.#volumeKey(hostId, shareName), folder: "" };
    const writer = await coded(writeThere(files, relPath, append, names, place));
    return {
      get size() {
        return writer.size;
      },
      write: (bytes) => coded(writer.write(bytes)),
      ...(writer.truncate
        ? { truncate: (size: number) => coded(writer.truncate?.(size) ?? Promise.resolve()) }
        : {}),
      finish: () =>
        coded(
          (async () => {
            await writer.finish();
            const name = remote.slice(remote.lastIndexOf("/") + 1);
            const parent = remote.slice(0, remote.lastIndexOf("/")) || `/${shareName}`;
            // The one that was written: made beside its place, or at it.
            const there = seen.made ?? seen.there;
            if (!there) throw new YoreError(`${remote} is not there after writing it`, "EIO");
            return this.#toRecord(hostId, shareName, parent, { ...there, name });
          })(),
        ),
      drop: () => writer.drop(),
    };
  }

  readonly fs: NeighborHostFs = {
    writesById: true,

    list: async (hostId, remote) => {
      const { share, shareName, relPath } = this.#resolveSharePath(hostId, remote);
      const entries = await share.listDir(relPath);
      const parentRemote = remote.replace(/\/+$/, "") || `/${shareName}`;
      return entries.map((e) => this.#toRecord(hostId, shareName, parentRemote, e));
    },

    stat: async (hostId, remote) => {
      const { share, shareName, relPath } = this.#resolveSharePath(hostId, remote);
      const st = await share.stat(relPath);
      if (!st) return null;
      const clean = remote.replace(/\/+$/, "");
      const slash = clean.lastIndexOf("/");
      const parentRemote = slash > 0 ? clean.slice(0, slash) : `/${shareName}`;
      return {
        ...this.#toRecord(hostId, shareName, parentRemote, st),
        path: clean,
      };
    },

    readBlob: async (hostId, remote) => {
      const { share, relPath } = this.#resolveSharePath(hostId, remote);
      const pieces = await readWhole(share, relPath);
      return new Blob(pieces as BlobPart[], { type: mimeForName(remote) });
    },

    openReadSource: async (hostId, remote): Promise<NeighborReadSource> => {
      const { share, relPath } = this.#resolveSharePath(hostId, remote);
      const st = await share.stat(relPath);
      if (!st) throw new YoreError(`No such file: ${remote}`, "ENOENT");
      return {
        size: st.size,
        read: (offset, length) => share.readRange(relPath, offset, length),
        close: () => Promise.resolve(),
      };
    },

    openWriter: (hostId, remote, { append, record }) =>
      this.#openWriter(hostId, remote, append, record),

    write: async (hostId, remote, record) => {
      const content = contentOf(record);
      if (content === null) throw new YoreError(`${remote} has no content to write`, "EINVAL");
      const { type } = record as { type?: string };
      const kept =
        typeof content === "string" ? contentBlob({ body: content, type, name: remote }) : content;
      const writer = await this.#openWriter(hostId, remote, false, record);
      return (await writeWhole(writer, kept)) as NeighborRecord;
    },

    mkdir: async (hostId, remote) => {
      const { share, shareName, relPath } = this.#resolveSharePath(hostId, remote);
      await share.mkdir(relPath);
      const leaf = remote.slice(remote.lastIndexOf("/") + 1);
      const parentRemote = remote.slice(0, remote.lastIndexOf("/")) || `/${shareName}`;
      return this.#toRecord(hostId, shareName, parentRemote, {
        name: leaf,
        isDir: true,
        size: 0,
        allocationSize: 0,
        attributes: 0x10,
        createdMs: Date.now(),
        modifiedMs: Date.now(),
        indexNumber: 0n,
      });
    },

    move: async (hostId, srcRemote, dstRemote, { overwrite }) => {
      const src = this.#resolveSharePath(hostId, srcRemote);
      const dst = this.#resolveSharePath(hostId, dstRemote);
      if (src.shareName !== dst.shareName) {
        throw new YoreError("Cross-share move is not supported", "EXDEV");
      }
      try {
        await src.share.rename(src.relPath, dst.relPath, overwrite);
      } catch (error) {
        if (error instanceof SmbStatusError && error.status === NTSTATUS.OBJECT_NAME_COLLISION)
          throw new YoreError(`EEXIST: ${dstRemote} already exists`, "EEXIST");
        throw error;
      }
      return await this.fs.stat(hostId, dstRemote);
    },

    remove: async (hostId, remote) => {
      const { share, relPath } = this.#resolveSharePath(hostId, remote);
      const st = await share.stat(relPath);
      await share.remove(relPath, st?.isDir ?? false);
    },

    isWritablePath: (remote, hostId) => {
      const active = this.#sessions.get(hostId);
      if (!active) return false;
      const segs = remote.replace(/^\/+/, "").split("/").filter(Boolean);
      const shareName = segs[0];
      if (!shareName) return false;
      const m = active.mounted.get(shareName);
      return Boolean(m && !m.readOnly);
    },
  };
}
