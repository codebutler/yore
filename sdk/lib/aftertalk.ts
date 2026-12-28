// sdk/lib/aftertalk.ts — Hosts the real Swift + Dear ImGui `AfterTalkGUI.wasm`
// off-thread, supporting both:
//   1. Multi-window native CSD desktop mode (`startAfterTalkDesktop`) — each
//      AfterTalk window (`AfterTalk` Toolbar, `Chooser`, `File Browser`,
//      `Settings`, `Peers`, `Mounted Volumes`, etc.) runs as its own real
//      top-level chromeless Yore `Window`, and transient ImGui popups/menus
//      float as borderless `Surface` overlays, backed by ONE shared WebGL2
//      `OffscreenCanvas` in the worker (with automatic fallback to
//      single-window mode on older WASM binaries).
//   2. Single-canvas mode (`startAfterTalk`) — for `EngineSurface("aftertalk")`.
//
// Persistence maps `/home/aftertalk/` directly onto YoreFS (`vfs.appDataFolder("aftertalk")`)
// using YoreFS's native `forks.rsrc` (`com.apple.ResourceFork`) and `posix.xattrs`
// (`com.apple.FinderInfo`, `org.aftertalk.ProDOSInfo`, etc.) — zero `.xattrs/` sidecars.

import {
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../gui/environment.ts";
import { Box, Canvas, Surface, type Window } from "../gui/toolkit.ts";
import { connect, connectUdp, type Connection } from "../net/socket.ts";
import { readLocalStorage } from "../platform/storage.ts";
import {
  afpMounts,
  listAfpMounts,
  mountAfpShare,
  startAppleTalk,
  unmountAfpShare,
  type MountedAfpVolume,
} from "../system/appletalk.ts";
import { on as busOn } from "../system/bus.ts";
import { copyText, getClipboardText, readSystemClipboard } from "../system/clipboard.ts";
import { openFileDialog, saveFileDialog } from "../system/dialog.ts";
import { desktopEnvironment } from "../system/environment.ts";
import { onWindowResize } from "../system/environment/host.ts";
import * as vfs from "../system/files.ts";
import type { FileEntry, FileRecord } from "../system/files.ts";
import { storage } from "../system/prefs/app-state.ts";
import { Filer, Surf } from "../system/scripting/clients.ts";
import { addPort, enable as enableVnet, isEnabled as isVnetEnabled } from "../system/vnet.ts";
import { closeWindow, showSingleWindow } from "../system/windows.ts";
import { TOPIC_WINDOWS_CHANGED, bringToFront, workingArea } from "../system/windows/state.ts";
import { mountToolkitWindow } from "../system/windows/toolkit-app.ts";
import {
  WASI_WIN_FLAG_FOCUSED,
  WASI_WIN_FLAG_NO_TASKBAR,
  WASI_WIN_FLAG_POPUP,
  WASI_WIN_FLAG_TOOLTIP,
  type WorkerMountSummary,
  type WorkerPersistedNode,
  type WorkerPersistedXattr,
} from "./aftertalk/internal/aftertalk-worker.ts";
import { createPcmStream, postCanvasToWorker, type PcmStream } from "./engine-worker.ts";
import { ensureVfsDir } from "./wasm-fs.ts";

export const DEFAULT_AFTERTALK_BASE_URL = "https://codebutler.github.io/AfterTalk/demo/";
export const RESOURCE_FORK_XATTR = "com.apple.ResourceFork";
const BASE_URL_OVERRIDE_KEY = "yore.aftertalk.baseUrl";
const STORAGE_KEY = "yore-aftertalk-gui";
const WORKER_URL = new URL("./aftertalk/internal/aftertalk-worker.ts", import.meta.url);
const AFTERTALK_APP = "aftertalk";

type ToolkitCursor = Parameters<Canvas["cursor"]>[0];

interface AfterTalkPosixTimespec {
  readonly sec: number;
  readonly nsec: number;
}

export interface AfterTalkPosixMeta {
  readonly kind: "file" | "directory" | "symlink" | "fifo" | "socket" | "char" | "block";
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly rdev: number;
  readonly nlink: number;
  readonly inodeId?: string;
  readonly atime: AfterTalkPosixTimespec;
  readonly mtime: AfterTalkPosixTimespec;
  readonly ctime: AfterTalkPosixTimespec;
  readonly xattrs?: Readonly<Record<string, Uint8Array>>;
}

type AfterTalkPatchRecord = FileRecord & {
  blob?: Blob;
  forks?: Record<string, Blob>;
  posix?: AfterTalkPosixMeta;
};

type AfterTalkFileEntry = FileEntry & {
  readonly forks?: Readonly<Record<string, Blob>>;
  readonly posix?: AfterTalkPosixMeta;
};

// ImGuiMouseCursor_ enum (imgui.h)
const IMGUI_CURSORS: Readonly<Record<number, ToolkitCursor>> = {
  [-1]: "none",
  0: "default",
  1: "text",
  2: "move",
  3: "ns-resize",
  4: "ew-resize",
  5: "nesw-resize",
  6: "nwse-resize",
  7: "pointer",
  8: "default",
  9: "default",
  10: "not-allowed",
};

/** Subset of YoreFS operations needed for AfterTalk native persistence (injectable for tests). */
export interface AfterTalkVfsLike {
  stat(path: string): Promise<FileEntry | null>;
  list(path: string): Promise<FileEntry[]>;
  readBlob(path: string): Promise<Blob>;
  readFork(path: string, name: string): Promise<Blob | null>;
  writeBlob(path: string, bytes: Uint8Array): Promise<FileEntry>;
  patch(path: string, partial: AfterTalkPatchRecord): Promise<FileEntry>;
  mkdir(path: string): Promise<FileEntry>;
  remove(path: string): Promise<void>;
}

/** Where AfterTalk's WASI `/home/aftertalk/...` files persist in Yore VFS. */
function saveDir(): string {
  return vfs.appDataFolder("aftertalk");
}

/** Validates a relative persistence path under `/home/aftertalk/`. */
export function aftertalkSavePath(relPath: string, rootDir?: string): string | null {
  const parts = relPath.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === "..")) return null;
  const base = rootDir ?? saveDir();
  return `${base}/${parts.join("/")}`;
}

/** Resolves the CORS base URL for `AfterTalkGUI.wasm` and `assets/`. */
export function resolveAfterTalkBaseUrl(loadUrl?: string): string {
  if (loadUrl) {
    try {
      const parsed = new URL(loadUrl);
      const override = parsed.searchParams.get("base");
      if (override && /^https?:\/\//i.test(override)) {
        return override.endsWith("/") ? override : `${override}/`;
      }
    } catch {
      /* ignore non-URL load string */
    }
  }
  try {
    const stored = readLocalStorage(BASE_URL_OVERRIDE_KEY);
    if (stored && /^https?:\/\//i.test(stored)) {
      return stored.endsWith("/") ? stored : `${stored}/`;
    }
  } catch {
    /* ignore unbound storage */
  }
  return DEFAULT_AFTERTALK_BASE_URL;
}

// ── Native YoreFS `forks.rsrc` & `posix.xattrs` helpers ──────────────────

function defaultPosixForEntry(entry: AfterTalkFileEntry): AfterTalkPosixMeta {
  const existing = entry.posix;
  const ms = typeof entry.modifiedAt === "number" ? entry.modifiedAt : Date.now();
  const sec = Math.floor(ms / 1000);
  const nsec = Math.max(0, Math.round((ms - sec * 1000) * 1_000_000));
  const ts = { sec, nsec };
  const isDir = entry.type === "folder";
  if (existing) {
    return {
      kind: existing.kind,
      mode: existing.mode,
      uid: existing.uid,
      gid: existing.gid,
      rdev: existing.rdev,
      nlink: existing.nlink,
      ...(existing.inodeId ? { inodeId: existing.inodeId } : {}),
      atime: existing.atime,
      mtime: existing.mtime,
      ctime: existing.ctime,
      ...(existing.xattrs ? { xattrs: { ...existing.xattrs } } : {}),
    };
  }
  return {
    kind: isDir ? "directory" : "file",
    mode: isDir ? 0o040755 : 0o100644,
    uid: 0,
    gid: 0,
    rdev: 0,
    nlink: isDir ? 2 : 1,
    ...(entry.id ? { inodeId: entry.id } : {}),
    atime: ts,
    mtime: ts,
    ctime: ts,
  };
}

/** Recursively ensures `dirPath` exists in `fs`. */
async function ensureDirIn(fs: AfterTalkVfsLike, dirPath: string): Promise<void> {
  if (!dirPath || dirPath === "/") return;
  if (await fs.stat(dirPath)) return;
  const parent = dirPath.slice(0, dirPath.lastIndexOf("/")) || "/";
  if (parent !== "/" && parent !== dirPath) {
    await ensureDirIn(fs, parent);
  }
  try {
    await fs.mkdir(dirPath);
  } catch {
    /* concurrent create */
  }
}

/** Writes file bytes while preserving any existing native `forks` and `posix` metadata. */
export async function persistAfterTalkFile(
  fs: AfterTalkVfsLike,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const existing = await fs.stat(path);
  if (existing && existing.type !== "folder") {
    const partial: AfterTalkPatchRecord = {
      blob: new Blob([bytes.slice()]),
      size: bytes.byteLength,
    };
    await fs.patch(path, partial);
    return;
  }
  await ensureDirIn(fs, path.slice(0, path.lastIndexOf("/")));
  await fs.writeBlob(path, bytes);
}

/** Sets a native xattr: `com.apple.ResourceFork` → `forks.rsrc`; all others → `posix.xattrs`. */
export async function persistAfterTalkXattrSet(
  fs: AfterTalkVfsLike,
  path: string,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const cur = (await fs.stat(path)) as AfterTalkFileEntry | null;
  if (!cur) return;
  if (name === RESOURCE_FORK_XATTR) {
    const nextForks: Record<string, Blob> = {
      ...cur.forks,
      rsrc: new Blob([bytes.slice()], { type: "application/x-mac-resource-fork" }),
    };
    const partial: AfterTalkPatchRecord = { forks: nextForks };
    await fs.patch(path, partial);
    return;
  }
  const base = defaultPosixForEntry(cur);
  const nextXattrs: Record<string, Uint8Array> = {
    ...base.xattrs,
    [name]: bytes.slice(),
  };
  const partial: AfterTalkPatchRecord = { posix: { ...base, xattrs: nextXattrs } };
  await fs.patch(path, partial);
}

/** Removes a native xattr from `forks.rsrc` or `posix.xattrs`. */
export async function persistAfterTalkXattrDelete(
  fs: AfterTalkVfsLike,
  path: string,
  name: string,
): Promise<void> {
  const cur = (await fs.stat(path)) as AfterTalkFileEntry | null;
  if (!cur) return;
  if (name === RESOURCE_FORK_XATTR) {
    if (!cur.forks || !("rsrc" in cur.forks)) return;
    const nextForks: Record<string, Blob> = {};
    for (const [k, v] of Object.entries(cur.forks)) {
      if (k !== "rsrc") nextForks[k] = v;
    }
    const partial: AfterTalkPatchRecord = { forks: nextForks };
    await fs.patch(path, partial);
    return;
  }
  const existingXattrs = cur.posix?.xattrs;
  if (!existingXattrs || !(name in existingXattrs)) return;
  const base = defaultPosixForEntry(cur);
  const nextXattrs: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(existingXattrs)) {
    if (k !== name) nextXattrs[k] = v.slice();
  }
  const nextPosix: AfterTalkPosixMeta = Object.keys(nextXattrs).length
    ? { ...base, xattrs: nextXattrs }
    : {
        kind: base.kind,
        mode: base.mode,
        uid: base.uid,
        gid: base.gid,
        rdev: base.rdev,
        nlink: base.nlink,
        ...(base.inodeId ? { inodeId: base.inodeId } : {}),
        atime: base.atime,
        mtime: base.mtime,
        ctime: base.ctime,
      };
  const partial: AfterTalkPatchRecord = { posix: nextPosix };
  await fs.patch(path, partial);
}

/** Recursively reads all persisted files, folders, `forks.rsrc`, and `posix.xattrs`
 *  from `rootDir` into transferable `WorkerPersistedNode[]` records. */
export async function loadPersistedAfterTalkTree(
  fs: AfterTalkVfsLike,
  rootDir: string,
): Promise<{ nodes: WorkerPersistedNode[]; transfer: Transferable[] }> {
  await ensureDirIn(fs, rootDir);
  const nodes: WorkerPersistedNode[] = [];
  const transfer: Transferable[] = [];
  const prefix = rootDir.endsWith("/") ? rootDir : `${rootDir}/`;

  async function walk(dir: string): Promise<void> {
    let entries: FileEntry[];
    try {
      entries = await fs.list(dir);
    } catch {
      return;
    }
    for (const rawEntry of entries) {
      const entry = rawEntry as AfterTalkFileEntry;
      const fullPath = entry.path;
      if (!fullPath || !fullPath.startsWith(prefix)) continue;
      const relPath = fullPath.slice(prefix.length);
      if (!relPath || relPath === ".xattrs" || relPath.startsWith(".xattrs/")) continue;

      const xattrs: WorkerPersistedXattr[] = [];
      const posixXattrs = entry.posix?.xattrs;
      if (posixXattrs) {
        for (const [k, v] of Object.entries(posixXattrs)) {
          const copy =
            v instanceof Uint8Array
              ? v.slice()
              : new Uint8Array(
                  (v as ArrayBufferView).buffer,
                  (v as ArrayBufferView).byteOffset,
                  (v as ArrayBufferView).byteLength,
                ).slice();
          xattrs.push({ name: k, bytes: copy.buffer });
          transfer.push(copy.buffer);
        }
      }

      if (entry.type === "folder") {
        nodes.push({ relPath, isDir: true, xattrs });
        await walk(fullPath);
      } else {
        try {
          const rsrc = await fs.readFork(fullPath, "rsrc");
          if (rsrc) {
            const buf = await rsrc.arrayBuffer();
            xattrs.push({ name: RESOURCE_FORK_XATTR, bytes: buf });
            transfer.push(buf);
          }
        } catch {
          /* ignore missing fork */
        }
        try {
          const blob = await fs.readBlob(fullPath);
          const buf = await blob.arrayBuffer();
          nodes.push({ relPath, isDir: false, bytes: buf, xattrs });
          transfer.push(buf);
        } catch {
          /* skip unreadable entry */
        }
      }
    }
  }

  await walk(rootDir);
  return { nodes, transfer };
}

// ── Shared Session Contracts ──────────────────────────────────────────────

export interface AfterTalkSession {
  dispose(): Promise<void>;
}

export interface AfterTalkLaunch {
  readonly url?: string;
  readonly signal: AbortSignal;
  readonly ownerWindow?: () => Window | null;
  readonly onStatus?: (text: string) => void;
  readonly onTitle?: (title: string) => void;
  readonly onFailure: (message: string) => void;
}

export interface AfterTalkDesktopCallbacks {
  readonly url?: string;
  readonly getPrimaryWindow: () => Window | null;
  readonly onStatus: (text: string) => void;
  readonly onAdopted: () => void;
  readonly onFailed: (message: string) => void;
  readonly setPrimaryTitle: (title: string) => void;
  readonly onAllClosed?: () => void;
}

export interface AfterTalkDesktopDriver {
  requestClose(): void;
  focusAll(): void;
  dispose(): Promise<void>;
}

interface YoreFsMountReq {
  readonly server?: string;
  readonly serverName?: string;
  readonly volume?: string;
  readonly username?: string;
  readonly password?: string;
  readonly isGuest?: boolean;
  readonly readOnly?: boolean;
  readonly reveal?: boolean;
}

type FromWorkerMsg =
  | { readonly type: "status"; readonly text: string }
  | { readonly type: "ready"; readonly mac: string; readonly multiWindow: boolean }
  | { readonly type: "fallback-single-window" }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "frame-commit"; readonly winId: number }
  | { readonly type: "cursor"; readonly cursor: number }
  | {
      readonly type: "view-open";
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly flags: number;
      readonly title: string;
      readonly zOrder: number;
      readonly primary: boolean;
    }
  | {
      readonly type: "view-geom";
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly flags: number;
      readonly title: string;
      readonly zOrder: number;
    }
  | { readonly type: "view-close"; readonly id: number }
  | { readonly type: "eth-tx"; readonly frame: ArrayBuffer }
  | { readonly type: "vfs-write"; readonly relPath: string; readonly bytes: ArrayBuffer }
  | { readonly type: "vfs-delete"; readonly relPath: string }
  | { readonly type: "vfs-mkdir"; readonly relPath: string }
  | {
      readonly type: "vfs-xattr-set";
      readonly relPath: string;
      readonly name: string;
      readonly bytes: ArrayBuffer;
    }
  | { readonly type: "vfs-xattr-delete"; readonly relPath: string; readonly name: string }
  | { readonly type: "yorefs-mount"; readonly reqId: number; readonly req: YoreFsMountReq }
  | { readonly type: "yorefs-unmount"; readonly mountPath: string }
  | { readonly type: "yorefs-reveal"; readonly mountPath: string }
  | {
      readonly type: "tcp-connect";
      readonly connId: number;
      readonly host: string;
      readonly port: number;
    }
  | { readonly type: "tcp-send"; readonly connId: number; readonly bytes: ArrayBuffer }
  | { readonly type: "tcp-close"; readonly connId: number }
  | { readonly type: "udp-open"; readonly sockId: number }
  | {
      readonly type: "udp-send";
      readonly sockId: number;
      readonly host: string;
      readonly port: number;
      readonly bytes: ArrayBuffer;
    }
  | { readonly type: "udp-close"; readonly sockId: number }
  | { readonly type: "p2p-start"; readonly json: string }
  | { readonly type: "p2p-update-config"; readonly json: string }
  | { readonly type: "p2p-stop" }
  | { readonly type: "p2p-action"; readonly json: string }
  | { readonly type: "p2p-accept-signal"; readonly code: string }
  | { readonly type: "clipboard-set"; readonly text: string }
  | { readonly type: "download-file"; readonly name: string; readonly bytes: ArrayBuffer }
  | { readonly type: "pick-files"; readonly reqId: number; readonly multiple: boolean }
  | { readonly type: "open-url"; readonly url: string }
  | {
      readonly type: "audio-pcm";
      readonly bytes: ArrayBuffer;
      readonly sampleRate: number;
      readonly channels: number;
      readonly bitsPerSample: number;
    }
  | { readonly type: "audio-stop" }
  | { readonly type: "storage-set"; readonly key: string; readonly value: string };

interface P2PIdentity {
  readonly seedHex: string;
  readonly peerID: string;
  readonly encryptionPublicKeyHex: string;
  readonly peerCode: string;
  readonly fingerprint: string;
  readonly defaultVirtualNetwork: number;
}

interface P2PBridgeInstance {
  readonly identity: P2PIdentity;
  onEvent: ((ev: { type?: string; snapshot?: unknown }) => void) | null;
  onInboxMessage: ((msg: unknown) => void) | null;
  snapshot(): unknown;
  start(cfg?: Record<string, unknown>): void;
  updateConfig(cfg?: Record<string, unknown>): void;
  stop(): void;
  handleAction(action: Record<string, unknown>): Promise<void>;
  acceptWebRTCSignal(code: string): Promise<void>;
}

interface P2PBridgeSwitch {
  attach(portId: string, onFrame: (frame: Uint8Array) => void): () => void;
  send(portId: string, frame: Uint8Array): void;
}

function summarizeMounts(mounts: readonly MountedAfpVolume[]): WorkerMountSummary[] {
  return mounts.map((m) => ({
    path: m.path,
    volume: m.volume,
    server: m.server,
    address: m.address,
    readOnly: m.readOnly,
  }));
}

function loadStorageSeed(): Record<string, string> {
  try {
    const raw = storage.getJson(STORAGE_KEY, {});
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveStorageEntry(cache: Record<string, string>, key: string, value: string): void {
  cache[key] = value;
  try {
    storage.setJson(STORAGE_KEY, cache);
  } catch {
    /* ignore quota / unbound storage */
  }
}

function decodePcmChannels(
  bytes: ArrayBuffer,
  channels: number,
  bitsPerSample: number,
): Float32Array<ArrayBuffer>[] {
  const chCount = Math.max(1, Math.min(2, channels || 1));
  const bytesPerSample = bitsPerSample === 8 ? 1 : 2;
  const frameBytes = bytesPerSample * chCount;
  const raw = new Uint8Array(bytes);
  const frameCount = Math.floor(raw.byteLength / frameBytes);
  const out: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < chCount; c++) out.push(new Float32Array(new ArrayBuffer(frameCount * 4)));
  const view = new DataView(bytes);
  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < chCount; c++) {
      const offset = (i * chCount + c) * bytesPerSample;
      const sample =
        bitsPerSample === 8
          ? (view.getUint8(offset) - 128) / 128
          : view.getInt16(offset, true) / 32768;
      const chBuf = out[c];
      if (chBuf) chBuf[i] = sample;
    }
  }
  return out;
}

async function createOptionalP2PBridge(
  ethSwitch: P2PBridgeSwitch,
  seedHex: string | undefined,
): Promise<P2PBridgeInstance | null> {
  try {
    const [bridgeMod, cryptoMod] = (await Promise.all([
      import("../../vendor/aftertalk/p2p/p2p-bridge.mjs") as Promise<unknown>,
      import("../../vendor/aftertalk/p2p/p2p-crypto.mjs") as Promise<unknown>,
    ])) as [
      { BrowserP2PBridge?: new (opts: Record<string, unknown>) => P2PBridgeInstance },
      {
        deriveNodeIdentity?: (seed?: Uint8Array) => P2PIdentity;
        hexToBytes?: (h: string) => Uint8Array | null;
      },
    ];
    if (!bridgeMod.BrowserP2PBridge || !cryptoMod.deriveNodeIdentity) return null;
    const seedBytes = seedHex && cryptoMod.hexToBytes ? cryptoMod.hexToBytes(seedHex) : null;
    const identity = cryptoMod.deriveNodeIdentity(seedBytes ?? undefined);
    return new bridgeMod.BrowserP2PBridge({
      ethSwitch,
      identity,
      nostrEnabled: true,
    });
  } catch (err) {
    console.warn("[aftertalk] P2P bridge unavailable:", err);
    return null;
  }
}

function parseJsonObj(raw: string): Record<string, unknown> {
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isTransientWindow(flags: number): boolean {
  return (flags & (WASI_WIN_FLAG_POPUP | WASI_WIN_FLAG_TOOLTIP | WASI_WIN_FLAG_NO_TASKBAR)) !== 0;
}

function wireCanvasInput(
  canvas: Canvas,
  worker: Worker,
  isDisposed: () => boolean,
  coordMode: "local" | "desktop",
  onFocusWin?: () => void,
): () => void {
  const mapButton = (btn: number) => (btn === 2 ? 1 : btn === 1 ? 2 : 0);
  const toPos = (clientX: number, clientY: number) => {
    if (coordMode === "desktop") {
      return { x: Math.round(clientX), y: Math.round(clientY) };
    }
    const rect = canvas.measure();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  let draggingButton: number | null = null;
  let offPointerAction: (() => void) | null = null;
  if (coordMode === "desktop") {
    const pointerActions = desktopEnvironment().services.pointerAction;
    if (pointerActions) {
      offPointerAction = pointerActions.subscribe((e) => {
        if (draggingButton === null || isDisposed()) return undefined;
        const { x, y } = toPos(e.x, e.y);
        if (e.phase === "move") {
          worker.postMessage({ type: "mouse-move", x, y });
          return "prevent-default";
        }
        if (e.phase === "up" || e.phase === "cancel") {
          const btn = draggingButton;
          draggingButton = null;
          worker.postMessage({
            type: "mouse-button",
            button: btn,
            down: false,
            x,
            y,
            ctrl: false,
            shift: false,
            alt: false,
            meta: false,
          });
          return "prevent-default";
        }
        return undefined;
      });
    }
  }

  canvas.onPointer((pt) => {
    if (isDisposed()) return;
    const { x, y } = toPos(pt.clientX, pt.clientY);
    if (pt.phase === "move") {
      if (draggingButton !== null && offPointerAction) return;
      worker.postMessage({ type: "mouse-move", x, y });
    } else if (pt.phase === "down") {
      onFocusWin?.();
      canvas.focus();
      const mapped = mapButton(pt.button);
      if (offPointerAction) {
        draggingButton = mapped;
      } else {
        canvas.capturePointer(pt.pointerId);
      }
      worker.postMessage({
        type: "mouse-button",
        button: mapped,
        down: true,
        x,
        y,
        ctrl: pt.modifiers.ctrl,
        shift: pt.modifiers.shift,
        alt: pt.modifiers.alt,
        meta: pt.modifiers.meta,
      });
    } else if (pt.phase === "up" || pt.phase === "cancel") {
      if (draggingButton !== null && offPointerAction) {
        draggingButton = null;
      }
      worker.postMessage({
        type: "mouse-button",
        button: mapButton(pt.button),
        down: false,
        x,
        y,
        ctrl: pt.modifiers.ctrl,
        shift: pt.modifiers.shift,
        alt: pt.modifiers.alt,
        meta: pt.modifiers.meta,
      });
    }
  });

  canvas.onRightClick(() => ({ type: "consume" }));

  canvas.onWheel((wheel) => {
    if (isDisposed()) return undefined;
    const scale = wheel.unit === "line" ? 1 : wheel.unit === "page" ? 6 : 1 / 40;
    worker.postMessage({
      type: "wheel",
      dx: -wheel.deltaX * scale,
      dy: -wheel.deltaY * scale,
    });
    return { type: "prevent-default" };
  });

  canvas.onKeyStroke((key) => {
    if (isDisposed()) return undefined;
    const postKey = (clipboard?: string) => {
      if (isDisposed()) return;
      worker.postMessage({
        type: "key",
        down: key.kind === "down",
        code: key.code,
        key: key.key,
        ctrl: key.ctrl,
        shift: key.shift,
        alt: key.alt,
        meta: key.meta,
        ...(clipboard !== undefined ? { clipboard } : {}),
      });
    };
    const isPaste = key.kind === "down" && (key.meta || key.ctrl) && key.code === "KeyV";
    if (isPaste) {
      void readSystemClipboard()
        .then((txt) => {
          postKey(txt ?? getClipboardText());
        })
        .catch(() => {
          postKey(getClipboardText());
        });
    } else {
      postKey();
    }
    return key.meta ? { type: "prevent-default" } : { type: "consume" };
  });

  canvas.onFocusChange((focused) => {
    if (!isDisposed()) worker.postMessage({ type: "focus", focused });
  });

  return () => {
    draggingButton = null;
    offPointerAction?.();
    offPointerAction = null;
  };
}

// ── Shared Core Host (networking, P2P, YoreFS mounts, native persistence) ─

interface SharedHostState {
  readonly worker: Worker;
  readonly storageCache: Record<string, string>;
  readonly p2pBridge: P2PBridgeInstance | null;
  readonly p2pIdentityJson: string | null;
  readonly persistedNodes: WorkerPersistedNode[];
  readonly persistedTransfer: Transferable[];
  readonly isDisposed: () => boolean;
  handleCommonMessage(msg: FromWorkerMsg): boolean;
  attachEthernet(mac: string): void;
  dispose(): Promise<void>;
}

async function createSharedHost(opts: {
  signal?: AbortSignal;
  ownerWindow: () => Window | null;
  onStatus?: (text: string) => void;
}): Promise<SharedHostState> {
  opts.signal?.throwIfAborted();
  opts.onStatus?.("Restoring AfterTalk settings…");
  const { nodes: persistedNodes, transfer: persistedTransfer } = await loadPersistedAfterTalkTree(
    vfs,
    saveDir(),
  );
  opts.signal?.throwIfAborted();

  let disposed = false;
  const isDisposed = () => disposed;
  const abort = new AbortController();
  const cleanups: Array<() => void> = [];
  const storageCache = loadStorageSeed();
  const tcpConns = new Map<number, Connection>();
  const udpConns = new Map<number, Map<string, Connection>>();
  let pcm: PcmStream | null = null;
  let vnetPort: { id: string; detach(): void } | null = null;
  let ethTxController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const pendingTx: Uint8Array[] = [];
  let writes = Promise.resolve();

  const worker = new Worker(WORKER_URL, { type: "module" });

  const p2pPorts = new Map<string, (frame: Uint8Array) => void>();
  const sendToVnet = (frame: Uint8Array) => {
    if (ethTxController) {
      try {
        ethTxController.enqueue(frame);
      } catch {
        /* stream closed */
      }
    } else if (pendingTx.length < 64) {
      pendingTx.push(frame);
    }
  };
  const deliverToWorker = (frame: Uint8Array) => {
    if (isDisposed() || frame.byteLength < 14) return;
    const copy = frame.slice();
    worker.postMessage({ type: "eth-rx", frame: copy.buffer }, [copy.buffer]);
  };
  const p2pSwitch: P2PBridgeSwitch = {
    attach(portId, onFrame) {
      p2pPorts.set(portId, onFrame);
      return () => {
        p2pPorts.delete(portId);
      };
    },
    send(fromPortId, frame) {
      if (isDisposed() || frame.byteLength < 14) return;
      deliverToWorker(frame);
      sendToVnet(frame);
      for (const [id, fn] of p2pPorts) {
        if (id !== fromPortId) {
          try {
            fn(frame);
          } catch {
            /* ignore peer drop */
          }
        }
      }
    },
  };

  const p2pBridge = await createOptionalP2PBridge(p2pSwitch, storageCache["p2p_seed_hex"]);
  if (opts.signal?.aborted) {
    worker.terminate();
    opts.signal.throwIfAborted();
  }
  if (p2pBridge) {
    if (!storageCache["p2p_seed_hex"] && p2pBridge.identity.seedHex) {
      saveStorageEntry(storageCache, "p2p_seed_hex", p2pBridge.identity.seedHex);
    }
    p2pBridge.onEvent = (ev) => {
      if (isDisposed()) return;
      const snap = ev.snapshot ?? p2pBridge.snapshot();
      if (snap) worker.postMessage({ type: "p2p-state", json: JSON.stringify(snap) });
      if (ev.type === "peer_connected") {
        worker.postMessage({ type: "action", name: "refresh" });
      }
    };
    p2pBridge.onInboxMessage = (msg) => {
      if (isDisposed() || !msg) return;
      worker.postMessage({ type: "p2p-inbox", json: JSON.stringify(msg) });
    };
  }

  cleanups.push(
    afpMounts.on((mounts) => {
      if (!isDisposed()) {
        worker.postMessage({ type: "yorefs-sync-mounts", mounts: summarizeMounts(mounts) });
      }
    }),
  );

  function enqueueVfsMutation(op: () => Promise<void>): void {
    writes = writes.then(op).catch((err: unknown) => {
      console.warn("[aftertalk] persistence write failed:", err);
    });
  }

  async function attachEthernetPort(mac: string): Promise<void> {
    if (isDisposed()) return;
    if (!isVnetEnabled()) {
      await enableVnet({ persist: false });
    }
    if (isDisposed()) return;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        ethTxController = controller;
        for (const frame of pendingTx.splice(0, pendingTx.length)) {
          controller.enqueue(frame);
        }
      },
      cancel() {
        ethTxController = null;
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(frame) {
        if (isDisposed() || frame.byteLength < 14) return;
        deliverToWorker(frame);
        for (const fn of p2pPorts.values()) {
          try {
            fn(frame);
          } catch {
            /* ignore peer drop */
          }
        }
      },
    });
    vnetPort = addPort({ readable, writable }, { mac });
    void startAppleTalk().catch(() => {});
    setTimeout(() => {
      if (!isDisposed()) worker.postMessage({ type: "action", name: "refresh" });
    }, 250);
  }

  async function handleYoreFsMount(reqId: number, req: YoreFsMountReq): Promise<void> {
    try {
      const host = (req.server || req.serverName || "").trim();
      const volume = (req.volume || "").trim();
      if (!host || !volume) throw new Error("Missing server address or volume name.");
      const mounted = await mountAfpShare({
        host,
        volume,
        user: req.isGuest === false ? req.username : undefined,
        password: req.isGuest === false ? req.password : undefined,
        readOnly: req.readOnly === true,
      });
      if (isDisposed()) return;
      worker.postMessage({
        type: "yorefs-mount-complete",
        reqId,
        ok: true,
        message: mounted.path,
      });
      if (req.reveal !== false) {
        void Filer.openFolder({ path: mounted.path });
      }
    } catch (err) {
      if (isDisposed()) return;
      const message = err instanceof Error ? err.message : String(err);
      worker.postMessage({
        type: "yorefs-mount-complete",
        reqId,
        ok: false,
        message,
      });
    }
  }

  async function handleTcpConnect(connId: number, host: string, port: number): Promise<void> {
    try {
      if (!isVnetEnabled()) await enableVnet({ persist: false });
      const conn = await connect(host, port, { signal: abort.signal });
      if (isDisposed()) {
        conn.close();
        return;
      }
      tcpConns.set(connId, conn);
      conn.onData(({ bytes }) => {
        if (isDisposed()) return;
        const copy = bytes.slice();
        worker.postMessage({ type: "tcp-data", connId, bytes: copy.buffer }, [copy.buffer]);
      });
      conn.onClose(({ error }) => {
        tcpConns.delete(connId);
        if (!isDisposed()) worker.postMessage({ type: "tcp-close", connId, isError: error });
      });
      worker.postMessage({ type: "tcp-connected", connId, ok: true });
    } catch {
      if (!isDisposed()) worker.postMessage({ type: "tcp-connected", connId, ok: false });
    }
  }

  async function handleUdpSend(
    sockId: number,
    host: string,
    port: number,
    bytes: ArrayBuffer,
  ): Promise<void> {
    try {
      let peers = udpConns.get(sockId);
      if (!peers) {
        peers = new Map();
        udpConns.set(sockId, peers);
      }
      const key = `${host}:${String(port)}`;
      let conn = peers.get(key);
      if (!conn || !conn.open) {
        if (!isVnetEnabled()) await enableVnet({ persist: false });
        conn = await connectUdp(host, port, { signal: abort.signal });
        if (isDisposed()) {
          conn.close();
          return;
        }
        peers.set(key, conn);
        conn.onData(({ bytes: rx }) => {
          if (isDisposed()) return;
          const copy = rx.slice();
          worker.postMessage({ type: "udp-data", sockId, host, port, bytes: copy.buffer }, [
            copy.buffer,
          ]);
        });
        conn.onClose(() => {
          peers.delete(key);
        });
      }
      conn.send(new Uint8Array(bytes));
    } catch {
      /* UDP send is best-effort */
    }
  }

  async function handleDownloadFile(name: string, bytes: ArrayBuffer): Promise<void> {
    const parent = opts.ownerWindow() ?? undefined;
    const dest = await saveFileDialog({ name, ...(parent ? { parent } : {}) });
    if (!dest || isDisposed()) return;
    await vfs.writeBlob(dest, new Uint8Array(bytes));
  }

  async function handlePickFiles(reqId: number): Promise<void> {
    try {
      const parent = opts.ownerWindow() ?? undefined;
      const picked = await openFileDialog(parent ? { parent } : {});
      if (isDisposed()) return;
      if (!picked) {
        worker.postMessage({ type: "file-picked", reqId, files: [] });
        return;
      }
      const blob = await vfs.readBlob(picked);
      if (isDisposed()) return;
      const buf = await blob.arrayBuffer();
      if (isDisposed()) return;
      const name = picked.split("/").pop() || "file";
      worker.postMessage({ type: "file-picked", reqId, files: [{ name, bytes: buf }] }, [buf]);
    } catch {
      if (!isDisposed()) worker.postMessage({ type: "file-picked", reqId, files: [] });
    }
  }

  function handleCommonMessage(msg: FromWorkerMsg): boolean {
    switch (msg.type) {
      case "eth-tx": {
        const frame = new Uint8Array(msg.frame);
        sendToVnet(frame);
        for (const fn of p2pPorts.values()) {
          try {
            fn(frame);
          } catch {
            /* ignore peer drop */
          }
        }
        return true;
      }
      case "vfs-write": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return true;
        const bytes = new Uint8Array(msg.bytes);
        enqueueVfsMutation(() => persistAfterTalkFile(vfs, path, bytes));
        return true;
      }
      case "vfs-delete": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return true;
        enqueueVfsMutation(async () => {
          try {
            await vfs.remove(path);
          } catch {
            /* already removed */
          }
        });
        return true;
      }
      case "vfs-mkdir": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return true;
        enqueueVfsMutation(() => ensureVfsDir(path));
        return true;
      }
      case "vfs-xattr-set": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return true;
        const bytes = new Uint8Array(msg.bytes);
        enqueueVfsMutation(() => persistAfterTalkXattrSet(vfs, path, msg.name, bytes));
        return true;
      }
      case "vfs-xattr-delete": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return true;
        enqueueVfsMutation(() => persistAfterTalkXattrDelete(vfs, path, msg.name));
        return true;
      }
      case "yorefs-mount":
        void handleYoreFsMount(msg.reqId, msg.req);
        return true;
      case "yorefs-unmount":
        void unmountAfpShare(msg.mountPath).catch((err: unknown) => {
          console.warn("[aftertalk] unmount failed:", err);
        });
        return true;
      case "yorefs-reveal":
        void Filer.openFolder({ path: msg.mountPath });
        return true;
      case "tcp-connect":
        void handleTcpConnect(msg.connId, msg.host, msg.port);
        return true;
      case "tcp-send": {
        const conn = tcpConns.get(msg.connId);
        if (conn?.open) conn.send(new Uint8Array(msg.bytes));
        return true;
      }
      case "tcp-close": {
        const conn = tcpConns.get(msg.connId);
        tcpConns.delete(msg.connId);
        conn?.close();
        return true;
      }
      case "udp-open":
        udpConns.set(msg.sockId, new Map());
        return true;
      case "udp-send":
        void handleUdpSend(msg.sockId, msg.host, msg.port, msg.bytes);
        return true;
      case "udp-close": {
        const peers = udpConns.get(msg.sockId);
        udpConns.delete(msg.sockId);
        if (peers) {
          for (const conn of peers.values()) conn.close();
        }
        return true;
      }
      case "p2p-start":
        p2pBridge?.start(parseJsonObj(msg.json));
        return true;
      case "p2p-update-config":
        p2pBridge?.updateConfig(parseJsonObj(msg.json));
        return true;
      case "p2p-stop":
        p2pBridge?.stop();
        return true;
      case "p2p-action":
        if (p2pBridge) {
          void p2pBridge.handleAction(parseJsonObj(msg.json)).catch((err: unknown) => {
            console.warn("[aftertalk] P2P action failed:", err);
          });
        }
        return true;
      case "p2p-accept-signal":
        if (p2pBridge) {
          void p2pBridge.acceptWebRTCSignal(msg.code).catch((err: unknown) => {
            console.warn("[aftertalk] P2P signal failed:", err);
          });
        }
        return true;
      case "clipboard-set":
        void copyText(msg.text);
        return true;
      case "download-file":
        void handleDownloadFile(msg.name, msg.bytes).catch((err: unknown) => {
          console.warn("[aftertalk] download save failed:", err);
        });
        return true;
      case "pick-files":
        void handlePickFiles(msg.reqId);
        return true;
      case "open-url":
        void Surf.openTab({ url: msg.url });
        return true;
      case "audio-pcm": {
        try {
          pcm ??= createPcmStream();
          const channels = decodePcmChannels(msg.bytes, msg.channels, msg.bitsPerSample);
          pcm.play(msg.sampleRate || 22050, channels);
        } catch {
          /* ignore audio drop */
        }
        return true;
      }
      case "audio-stop":
        if (pcm) {
          try {
            pcm.close();
          } catch {
            /* ignore */
          }
          pcm = null;
        }
        return true;
      case "storage-set":
        saveStorageEntry(storageCache, msg.key, msg.value);
        return true;
      default:
        return false;
    }
  }

  const p2pIdentityJson = p2pBridge
    ? JSON.stringify({
        seedHex: p2pBridge.identity.seedHex,
        peerID: p2pBridge.identity.peerID,
        encryptionPublicKeyHex: p2pBridge.identity.encryptionPublicKeyHex,
        peerCode: p2pBridge.identity.peerCode,
        fingerprint: p2pBridge.identity.fingerprint,
        defaultVirtualNetwork: p2pBridge.identity.defaultVirtualNetwork,
      })
    : null;

  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> =>
    (disposal ??= (async () => {
      if (disposed) return;
      disposed = true;
      abort.abort();
      for (const fn of cleanups.splice(0, cleanups.length)) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      try {
        p2pBridge?.stop();
      } catch {
        /* ignore */
      }
      p2pPorts.clear();
      for (const conn of tcpConns.values()) {
        try {
          conn.close();
        } catch {
          /* ignore */
        }
      }
      tcpConns.clear();
      for (const peers of udpConns.values()) {
        for (const conn of peers.values()) {
          try {
            conn.close();
          } catch {
            /* ignore */
          }
        }
      }
      udpConns.clear();
      if (vnetPort) {
        try {
          vnetPort.detach();
        } catch {
          /* ignore */
        }
        vnetPort = null;
      }
      if (ethTxController) {
        try {
          ethTxController.close();
        } catch {
          /* ignore */
        }
        ethTxController = null;
      }
      if (pcm) {
        try {
          pcm.close();
        } catch {
          /* ignore */
        }
        pcm = null;
      }
      try {
        worker.postMessage({ type: "shutdown" });
      } catch {
        /* ignore */
      }
      await writes;
      setTimeout(() => {
        try {
          worker.terminate();
        } catch {
          /* ignore */
        }
      }, 200);
    })());

  return {
    worker,
    storageCache,
    p2pBridge,
    p2pIdentityJson,
    persistedNodes,
    persistedTransfer,
    isDisposed,
    handleCommonMessage,
    attachEthernet(mac: string) {
      void attachEthernetPort(mac).catch((err: unknown) => {
        console.warn("[aftertalk] vnet attach failed:", err);
      });
    },
    dispose,
  };
}

// ── Mode 1: Single-Canvas Session (`EngineSurface("aftertalk")`) ─────────

/** Starts the real `AfterTalkGUI.wasm` engine inside a single `Canvas`. */
export async function startAfterTalk(
  canvas: Canvas,
  launch: AfterTalkLaunch,
): Promise<AfterTalkSession> {
  const { signal } = launch;
  const host = await createSharedHost({
    signal,
    ownerWindow: () => launch.ownerWindow?.() ?? null,
    onStatus: launch.onStatus,
  });
  const { worker, isDisposed } = host;

  const env = mountedEnvironmentOf(canvas);
  const readDpr = () => {
    const scale = env?.services.geometry.read().scale;
    return scale && Number.isFinite(scale) ? Math.max(1, Math.min(3, scale)) : 1;
  };
  const readDarkMode = () => env?.services.preferences.read().colorScheme === "dark";
  const measured = canvas.measureLayout();
  const initWidth = Math.max(320, Math.round(measured.width || 960));
  const initHeight = Math.max(240, Math.round(measured.height || 640));
  const initDpr = readDpr();

  const transfer = transferCanvasToWorker(
    canvas,
    Math.max(1, Math.round(initWidth * initDpr)),
    Math.max(1, Math.round(initHeight * initDpr)),
  );
  if (transfer.displayPaced) {
    onCanvasWorkerFrameDue(canvas, () => {
      if (!isDisposed()) worker.postMessage({ type: "frame-due" });
    });
  }

  const unsubs: Array<() => void> = [];
  if (env) {
    unsubs.push(
      env.services.preferences.subscribe(() => {
        if (!isDisposed()) worker.postMessage({ type: "dark-mode", dark: readDarkMode() });
      }),
    );
    unsubs.push(
      env.services.geometry.subscribe(() => {
        if (isDisposed()) return;
        const rect = canvas.measure();
        if (rect.width > 0 && rect.height > 0) {
          worker.postMessage({
            type: "resize",
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            dpr: readDpr(),
          });
        }
      }),
    );
  }

  wireCanvasInput(canvas, worker, isDisposed, "local");
  canvas.onResize((sample) => {
    if (isDisposed() || sample.id !== canvas.id || sample.width <= 0 || sample.height <= 0) return;
    worker.postMessage({
      type: "resize",
      width: Math.round(sample.width),
      height: Math.round(sample.height),
      dpr: readDpr(),
    });
  });

  let readyResolve!: () => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let isReady = false;

  worker.onmessage = (ev: MessageEvent<FromWorkerMsg>) => {
    if (isDisposed()) return;
    const msg = ev.data;
    if (host.handleCommonMessage(msg)) return;
    switch (msg.type) {
      case "status":
        launch.onStatus?.(msg.text);
        return;
      case "ready": {
        const rect = canvas.measure();
        if (rect.width > 0 && rect.height > 0) {
          worker.postMessage({
            type: "resize",
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            dpr: readDpr(),
          });
        }
        worker.postMessage({ type: "dark-mode", dark: readDarkMode() });
        isReady = true;
        readyResolve();
        host.attachEthernet(msg.mac);
        queueMicrotask(() => {
          if (!isDisposed()) canvas.focus();
        });
        return;
      }
      case "error":
        if (!isReady) readyReject(new Error(msg.message));
        else launch.onFailure(msg.message);
        return;
      case "frame-commit":
        commitCanvasWorkerFrame(canvas);
        return;
      case "cursor":
        canvas.cursor(IMGUI_CURSORS[msg.cursor] ?? "default");
        return;
    }
  };

  worker.onerror = (ev: ErrorEvent) => {
    if (isDisposed()) return;
    const message = ev.message || "AfterTalk worker crashed";
    if (!isReady) readyReject(new Error(message));
    else launch.onFailure(message);
  };

  const dispose = async (): Promise<void> => {
    signal.removeEventListener("abort", onAbort);
    for (const fn of unsubs.splice(0, unsubs.length)) fn();
    readyReject(new Error("AfterTalk session closed"));
    await host.dispose();
  };
  const onAbort = () => {
    void dispose();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const isMacOS =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

  postCanvasToWorker(
    worker,
    transfer,
    {
      type: "init",
      multiWindow: false,
      width: initWidth,
      height: initHeight,
      workX: 0,
      workY: 0,
      workW: initWidth,
      workH: initHeight,
      dpr: initDpr,
      darkMode: readDarkMode(),
      isMacOS,
      displayPaced: transfer.displayPaced,
      baseUrl: resolveAfterTalkBaseUrl(launch.url),
      storageSeed: host.storageCache,
      mounts: summarizeMounts(listAfpMounts()),
      persistedNodes: host.persistedNodes,
      p2pIdentityJson: host.p2pIdentityJson,
      autoStartP2P: Boolean(host.p2pBridge),
    },
    host.persistedTransfer,
  );

  try {
    await ready;
  } catch (err) {
    await dispose();
    throw err;
  }

  return { dispose };
}

// ── Mode 2: Multi-Window Native CSD Desktop Session (`apps/aftertalk/`) ──

interface DesktopViewRecord {
  readonly id: number;
  readonly primary: boolean;
  readonly transient: boolean;
  canvas: Canvas | null;
  hostBox: Box | null;
  window: Window | null;
  surface: Surface | null;
  unwire: (() => void) | null;
  lastX: number;
  lastY: number;
  lastW: number;
  lastH: number;
  flags: number;
  title: string;
  zOrder: number;
}

/** Boots AfterTalk in native CSD multi-window desktop mode (mirroring
 *  `apps/berrrywine/wine-worker-shell.ts`), where each top-level AfterTalk
 *  window is a real chromeless Yore `Window` and popups/menus float on top. */
export async function startAfterTalkDesktop(
  primaryHost: Box,
  callbacks: AfterTalkDesktopCallbacks,
): Promise<AfterTalkDesktopDriver> {
  const env = mountedEnvironmentOf(primaryHost) ?? desktopEnvironment();
  const readDpr = () => {
    const scale = env.services.geometry.read().scale;
    return scale && Number.isFinite(scale) ? Math.max(1, Math.min(3, scale)) : 1;
  };
  const readDarkMode = () => env.services.preferences.read().colorScheme === "dark";
  const readArea = () => {
    const area = workingArea();
    return {
      x: Math.round(area.left),
      y: Math.round(area.top),
      w: Math.max(320, Math.round(area.width)),
      h: Math.max(240, Math.round(area.height)),
    };
  };

  const host = await createSharedHost({
    ownerWindow: () => callbacks.getPrimaryWindow(),
    onStatus: callbacks.onStatus,
  });
  const { worker, isDisposed } = host;

  const views = new Map<number, DesktopViewRecord>();
  let currentCursor: ToolkitCursor = "default";
  let fallbackCanvas: Canvas | null = null;
  let frameDueScheduled = false;
  let lastFocusedId = 0;
  let hostFocused: boolean | null = null;
  let primaryAdopted = false;
  const unsubs: Array<() => void> = [];

  function scheduleFrameDue(): void {
    if (isDisposed() || frameDueScheduled) return;
    frameDueScheduled = true;
    queueMicrotask(() => {
      frameDueScheduled = false;
      if (!isDisposed()) worker.postMessage({ type: "frame-due" });
    });
  }

  function applyCursor(cursor: ToolkitCursor): void {
    if (cursor === currentCursor) return;
    currentCursor = cursor;
    if (fallbackCanvas) fallbackCanvas.cursor(cursor);
    for (const v of views.values()) {
      v.canvas?.cursor(cursor);
    }
  }

  function stampStackPolicy(win: Window): void {
    win.appearance({
      clientDecorated: true,
      independentStack: true,
    });
  }

  function makeViewCanvas(w: number, h: number, interactive: boolean): Canvas {
    const canvas = new Canvas()
      .absolute()
      .left(0)
      .top(0)
      .display("block")
      .noOutline()
      .noSelect()
      .tabIndex(0)
      .w(Math.max(1, Math.ceil(w)))
      .h(Math.max(1, Math.ceil(h)))
      .cursor(currentCursor)
      .noDrag();
    if (!interactive) canvas.pointerEvents("none");
    return canvas;
  }

  function transferViewCanvas(winId: number, canvas: Canvas, w: number, h: number): void {
    const dpr = readDpr();
    const transfer = transferCanvasToWorker(
      canvas,
      Math.max(1, Math.ceil(w * dpr)),
      Math.max(1, Math.ceil(h * dpr)),
    );
    if (transfer.displayPaced) {
      onCanvasWorkerFrameDue(canvas, scheduleFrameDue);
    }
    postCanvasToWorker(worker, transfer, {
      type: "view-canvas",
      winId,
      displayPaced: transfer.displayPaced,
    });
  }

  function applyWindowGeometry(view: DesktopViewRecord): void {
    const w = Math.max(1, Math.ceil(view.lastW));
    const h = Math.max(1, Math.ceil(view.lastH));
    const left = Math.round(view.lastX);
    const top = Math.round(view.lastY);
    view.canvas?.w(w).h(h);
    if (view.transient && view.canvas) {
      view.canvas.left(left).top(top);
      view.surface?.z(900 + view.zOrder);
      return;
    }
    if (view.window) {
      view.window.setGeometry({ left, top, width: w, height: h });
    }
  }

  function focusViewInWasm(id: number): void {
    if (isDisposed()) return;
    lastFocusedId = id;
    worker.postMessage({ type: "focus-window", id });
  }

  function adoptPrimaryView(view: DesktopViewRecord): void {
    const win = callbacks.getPrimaryWindow();
    if (!win) return;
    primaryAdopted = true;
    const canvas = makeViewCanvas(view.lastW, view.lastH, true);
    primaryHost.child(canvas);
    view.canvas = canvas;
    view.hostBox = primaryHost;
    view.window = win;
    transferViewCanvas(view.id, canvas, view.lastW, view.lastH);
    view.unwire = wireCanvasInput(canvas, worker, isDisposed, "desktop", () => {
      if (view.window) bringToFront(view.window);
      focusViewInWasm(view.id);
    });
    callbacks.onAdopted();
    callbacks.setPrimaryTitle(view.title || "AfterTalk");
    stampStackPolicy(win);
    applyWindowGeometry(view);
    lastFocusedId = view.id;
    showSingleWindow(win);
    bringToFront(win);
    queueMicrotask(() => {
      if (!isDisposed()) canvas.focus();
    });
  }

  function spawnSecondaryView(view: DesktopViewRecord): void {
    const winId = view.id;
    void mountToolkitWindow(
      {
        app: AFTERTALK_APP,
        title: `AfterTalk · ${winId.toString(16)}`,
        label: view.title || "AfterTalk",
        width: Math.max(1, Math.ceil(view.lastW)),
        height: Math.max(1, Math.ceil(view.lastH)),
        noResize: true,
        noMaximize: true,
        noTitlebar: true,
        minimized: true,
        onClose: () => {
          if (!isDisposed()) worker.postMessage({ type: "close-window", id: winId });
        },
      },
      (win) => {
        view.window = win;
        win.title(view.title || "AfterTalk");
        const hostBox = new Box().grow().relative().clip().minH(0);
        win.flexCol().fill().child(hostBox);
        const canvas = makeViewCanvas(view.lastW, view.lastH, true);
        hostBox.child(canvas);
        view.hostBox = hostBox;
        view.canvas = canvas;
        transferViewCanvas(winId, canvas, view.lastW, view.lastH);
        return { hostBox };
      },
    ).then(({ win }) => {
      if (isDisposed() || views.get(winId) !== view) {
        void closeWindow(win);
        return;
      }
      stampStackPolicy(win);
      if (view.canvas) {
        view.unwire = wireCanvasInput(view.canvas, worker, isDisposed, "desktop", () => {
          lastFocusedId = winId;
          bringToFront(win);
          focusViewInWasm(winId);
        });
      }
      applyWindowGeometry(view);
      lastFocusedId = winId;
      showSingleWindow(win);
      bringToFront(win);
      focusViewInWasm(winId);
      queueMicrotask(() => {
        if (!isDisposed()) view.canvas?.focus();
      });
    });
  }

  function spawnTransientView(view: DesktopViewRecord): void {
    const isTooltipOnly =
      (view.flags & WASI_WIN_FLAG_TOOLTIP) !== 0 && (view.flags & WASI_WIN_FLAG_POPUP) === 0;
    const surface = new Surface({ shadow: false })
      .fixed()
      .inset(0)
      .z(900 + view.zOrder)
      .pointerEvents("none");
    const canvas = makeViewCanvas(view.lastW, view.lastH, !isTooltipOnly)
      .left(Math.round(view.lastX))
      .top(Math.round(view.lastY));
    if (!isTooltipOnly) canvas.pointerEvents("auto");
    surface.child(canvas).open(desktopEnvironment());
    view.surface = surface;
    view.canvas = canvas;
    transferViewCanvas(view.id, canvas, view.lastW, view.lastH);
    if (!isTooltipOnly) {
      view.unwire = wireCanvasInput(canvas, worker, isDisposed, "desktop", () => {
        focusViewInWasm(view.id);
      });
    }
  }

  function destroyView(view: DesktopViewRecord): void {
    views.delete(view.id);
    view.unwire?.();
    view.unwire = null;
    if (view.surface) {
      view.surface.close();
      view.surface = null;
      view.canvas = null;
      return;
    }
    if (view.canvas && view.hostBox) {
      view.hostBox.remove(view.canvas);
      view.canvas.dispose();
      view.canvas = null;
    }
    if (!view.primary && view.window) {
      view.window.detach();
      view.window = null;
    }
    // Check if any non-transient windows remain open; raise a survivor.
    const remainingTopLevel = [...views.values()].filter((v) => !v.transient);
    if (primaryAdopted && remainingTopLevel.length === 0) {
      callbacks.onAllClosed?.();
      return;
    }
    const survivor = remainingTopLevel.find(
      (v) => v.window && !v.window.isClosed() && !v.window.isMinimized(),
    );
    if (survivor?.window) {
      bringToFront(survivor.window);
      focusViewInWasm(survivor.id);
    }
  }

  function enterSingleWindowFallback(): void {
    const win = callbacks.getPrimaryWindow();
    if (!win || fallbackCanvas) return;
    const width = 960;
    const height = 640;
    const dpr = readDpr();
    win.setGeometry({ width, height });
    win.appearance({ clientDecorated: false });
    const canvas = new Canvas()
      .fill()
      .display("block")
      .noOutline()
      .noSelect()
      .tabIndex(0)
      .opaque(true)
      .keepFocused(true)
      .cursor(currentCursor);
    primaryHost.child(canvas);
    fallbackCanvas = canvas;
    callbacks.onAdopted();
    callbacks.setPrimaryTitle("AfterTalk");

    const rect = canvas.measure();
    const logicalW = Math.max(320, Math.round(rect.width || width));
    const logicalH = Math.max(240, Math.round(rect.height || height));
    const transfer = transferCanvasToWorker(
      canvas,
      Math.max(1, Math.round(logicalW * dpr)),
      Math.max(1, Math.round(logicalH * dpr)),
    );
    if (transfer.displayPaced) {
      onCanvasWorkerFrameDue(canvas, scheduleFrameDue);
    }
    wireCanvasInput(canvas, worker, isDisposed, "local");
    canvas.onResize((sample) => {
      if (isDisposed() || sample.id !== canvas.id || sample.width <= 0 || sample.height <= 0)
        return;
      worker.postMessage({
        type: "resize",
        width: Math.round(sample.width),
        height: Math.round(sample.height),
        dpr: readDpr(),
      });
    });
    postCanvasToWorker(worker, transfer, {
      type: "single-canvas",
      width: logicalW,
      height: logicalH,
      dpr,
      displayPaced: transfer.displayPaced,
    });
    queueMicrotask(() => {
      if (!isDisposed()) canvas.focus();
    });
  }

  // Subscribe to Light/Dark changes, desktop resize, and Yore WM focus changes.
  unsubs.push(
    env.services.preferences.subscribe(() => {
      if (!isDisposed()) worker.postMessage({ type: "dark-mode", dark: readDarkMode() });
    }),
  );
  unsubs.push(
    onWindowResize(() => {
      if (isDisposed()) return;
      const area = readArea();
      worker.postMessage({
        type: "work-area",
        x: area.x,
        y: area.y,
        width: area.w,
        height: area.h,
        dpr: readDpr(),
      });
    }),
  );
  unsubs.push(
    busOn(TOPIC_WINDOWS_CHANGED, () => {
      if (isDisposed()) return;
      const activeView = [...views.values()].find(
        (v) =>
          !v.transient &&
          v.window &&
          !v.window.isClosed() &&
          !v.window.isMinimized() &&
          v.window.isActive(),
      );
      const hasActive = Boolean(activeView);
      if (hasActive !== hostFocused) {
        hostFocused = hasActive;
        worker.postMessage({ type: "focus", focused: hasActive });
      }
      if (activeView && activeView.id !== lastFocusedId) {
        focusViewInWasm(activeView.id);
        activeView.canvas?.focus();
      }
    }),
  );

  worker.onmessage = (ev: MessageEvent<FromWorkerMsg>) => {
    if (isDisposed()) return;
    const msg = ev.data;
    if (host.handleCommonMessage(msg)) return;
    switch (msg.type) {
      case "status":
        callbacks.onStatus(msg.text);
        return;
      case "ready":
        worker.postMessage({ type: "dark-mode", dark: readDarkMode() });
        host.attachEthernet(msg.mac);
        return;
      case "fallback-single-window":
        enterSingleWindowFallback();
        return;
      case "error":
        callbacks.onFailed(msg.message);
        return;
      case "frame-commit": {
        if (msg.winId === 0 && fallbackCanvas) {
          commitCanvasWorkerFrame(fallbackCanvas);
          return;
        }
        const v = views.get(msg.winId);
        if (v?.canvas) commitCanvasWorkerFrame(v.canvas);
        return;
      }
      case "cursor":
        applyCursor(IMGUI_CURSORS[msg.cursor] ?? "default");
        return;
      case "view-open": {
        if (views.has(msg.id)) return;
        const transient = isTransientWindow(msg.flags);
        const view: DesktopViewRecord = {
          id: msg.id,
          primary: msg.primary && !transient && !primaryAdopted,
          transient,
          canvas: null,
          hostBox: null,
          window: null,
          surface: null,
          unwire: null,
          lastX: msg.x,
          lastY: msg.y,
          lastW: msg.w,
          lastH: msg.h,
          flags: msg.flags,
          title: msg.title,
          zOrder: msg.zOrder,
        };
        views.set(msg.id, view);
        if (transient) spawnTransientView(view);
        else if (view.primary) adoptPrimaryView(view);
        else spawnSecondaryView(view);
        return;
      }
      case "view-geom": {
        const view = views.get(msg.id);
        if (!view) return;
        const prevFlags = view.flags;
        view.lastX = msg.x;
        view.lastY = msg.y;
        view.lastW = msg.w;
        view.lastH = msg.h;
        view.flags = msg.flags;
        view.zOrder = msg.zOrder;
        if (msg.title && msg.title !== view.title) {
          view.title = msg.title;
          if (view.primary) callbacks.setPrimaryTitle(msg.title);
          else view.window?.title(msg.title);
        }
        applyWindowGeometry(view);
        if (
          !view.transient &&
          view.window &&
          (msg.flags & WASI_WIN_FLAG_FOCUSED) !== 0 &&
          (prevFlags & WASI_WIN_FLAG_FOCUSED) === 0 &&
          view.id !== lastFocusedId &&
          !view.window.isActive()
        ) {
          lastFocusedId = view.id;
          bringToFront(view.window);
        }
        return;
      }
      case "view-close": {
        const view = views.get(msg.id);
        if (view) destroyView(view);
        return;
      }
    }
  };

  worker.onerror = (ev: ErrorEvent) => {
    if (!isDisposed()) callbacks.onFailed(ev.message || "AfterTalk worker crashed");
  };

  const area = readArea();
  const isMacOS =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

  worker.postMessage(
    {
      type: "init",
      multiWindow: true,
      width: area.x + area.w,
      height: area.y + area.h,
      workX: area.x,
      workY: area.y,
      workW: area.w,
      workH: area.h,
      dpr: readDpr(),
      darkMode: readDarkMode(),
      isMacOS,
      displayPaced: false,
      baseUrl: resolveAfterTalkBaseUrl(callbacks.url),
      storageSeed: host.storageCache,
      mounts: summarizeMounts(listAfpMounts()),
      persistedNodes: host.persistedNodes,
      p2pIdentityJson: host.p2pIdentityJson,
      autoStartP2P: Boolean(host.p2pBridge),
    },
    host.persistedTransfer,
  );

  let disposedDesktop = false;
  return {
    requestClose() {
      if (isDisposed()) return;
      const primary = [...views.values()].find((v) => v.primary);
      if (primary) {
        worker.postMessage({ type: "close-window", id: primary.id });
      }
    },
    focusAll() {
      for (const v of views.values()) {
        if (!v.transient && v.window && !v.window.isClosed()) {
          showSingleWindow(v.window);
        }
      }
    },
    async dispose() {
      if (disposedDesktop) return;
      disposedDesktop = true;
      for (const fn of unsubs.splice(0, unsubs.length)) fn();
      for (const v of views.values()) {
        v.unwire?.();
        v.unwire = null;
        if (v.surface) {
          v.surface.close();
          v.surface = null;
        } else if (!v.primary && v.window) {
          v.window.detach();
          v.window = null;
        }
      }
      views.clear();
      fallbackCanvas = null;
      await host.dispose();
    },
  };
}
