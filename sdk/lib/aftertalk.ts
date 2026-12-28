// sdk/lib/aftertalk.ts — EngineSurface("aftertalk") session hosting the real
// Swift + Dear ImGui `AfterTalkGUI.wasm` off-thread on a retained Canvas.
//
// Bridges:
//   - EtherTalk Phase 2 L2 frames (`aftertalk_eth_*`) onto Yore's `vnet` bridge
//   - WebRTC + Nostr AppleTalk P2P (`aftertalk_p2p_*`) via `BrowserP2PBridge`
//   - Outbound TCP/UDP (`aftertalk_vnet_*`) through `sdk/net/socket.ts`
//   - YoreFS AFP volume mounts (`aftertalk_yorefs_*`) through `sdk/system/appletalk.ts`
//   - WASI config/home persistence (`/home/aftertalk/...`) into `vfs.appDataFolder("aftertalk")`
//   - File open/save dialogs, Surf links, clipboard, PCM audio, and Light/Dark sync.

import {
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../gui/environment.ts";
import type { Canvas, Window } from "../gui/toolkit.ts";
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
import { copyText, getClipboardText, readSystemClipboard } from "../system/clipboard.ts";
import { openFileDialog, saveFileDialog } from "../system/dialog.ts";
import * as vfs from "../system/files.ts";
import { storage } from "../system/prefs/app-state.ts";
import { Filer, Surf } from "../system/scripting/clients.ts";
import { addPort, enable as enableVnet, isEnabled as isVnetEnabled } from "../system/vnet.ts";
import { createPcmStream, postCanvasToWorker, type PcmStream } from "./engine-worker.ts";
import { ensureVfsDir, readVfsTree } from "./wasm-fs.ts";
import type {
  WorkerMountSummary,
  WorkerPersistedFile,
} from "./aftertalk/internal/aftertalk-worker.ts";

export const DEFAULT_AFTERTALK_BASE_URL = "https://codebutler.github.io/AfterTalk/demo/";
const BASE_URL_OVERRIDE_KEY = "yore.aftertalk.baseUrl";
const STORAGE_KEY = "yore-aftertalk-gui";
const WORKER_URL = new URL("./aftertalk/internal/aftertalk-worker.ts", import.meta.url);

type ToolkitCursor = Parameters<Canvas["cursor"]>[0];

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

/** Validates and resolves the sidecar VFS path for a persisted extended attribute. */
export function aftertalkXattrPath(
  relPath: string,
  attrName: string,
  rootDir?: string,
): string | null {
  if (!attrName) return null;
  const parts = relPath.split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === "..")) return null;
  const base = rootDir ?? saveDir();
  return `${base}/.xattrs/${parts.join("/")}/${encodeURIComponent(attrName)}`;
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
  | { readonly type: "ready"; readonly mac: string }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "frame-commit" }
  | { readonly type: "cursor"; readonly cursor: number }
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

/** Starts the real `AfterTalkGUI.wasm` engine inside `canvas`. */
export async function startAfterTalk(
  canvas: Canvas,
  launch: AfterTalkLaunch,
): Promise<AfterTalkSession> {
  const { signal } = launch;
  signal.throwIfAborted();

  launch.onStatus?.("Restoring AfterTalk settings…");
  const saved = await readVfsTree(saveDir(), { ensure: true });
  signal.throwIfAborted();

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

  // Lightweight in-session L2 hub linking AfterTalkGUI, Yore's vnet bridge,
  // and any WebRTC/Nostr P2P peer ports.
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
  let workerRef: Worker | null = null;
  const deliverToWorker = (frame: Uint8Array) => {
    if (isDisposed() || !workerRef || frame.byteLength < 14) return;
    const copy = frame.slice();
    workerRef.postMessage({ type: "eth-rx", frame: copy.buffer }, [copy.buffer]);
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

  // Initialize BrowserP2PBridge (WebRTC + Nostr signaling) with persisted seed.
  const p2pBridge = await createOptionalP2PBridge(p2pSwitch, storageCache["p2p_seed_hex"]);
  signal.throwIfAborted();
  if (p2pBridge) {
    if (!storageCache["p2p_seed_hex"] && p2pBridge.identity.seedHex) {
      saveStorageEntry(storageCache, "p2p_seed_hex", p2pBridge.identity.seedHex);
    }
    p2pBridge.onEvent = (ev) => {
      if (isDisposed() || !workerRef) return;
      const snap = ev.snapshot ?? p2pBridge.snapshot();
      if (snap) workerRef.postMessage({ type: "p2p-state", json: JSON.stringify(snap) });
      if (ev.type === "peer_connected") {
        workerRef.postMessage({ type: "action", name: "refresh" });
      }
    };
    p2pBridge.onInboxMessage = (msg) => {
      if (isDisposed() || !workerRef || !msg) return;
      workerRef.postMessage({ type: "p2p-inbox", json: JSON.stringify(msg) });
    };
  }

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

  // Transfer an OffscreenCanvas (context: "offscreen") so the worker creates
  // its own WebGL2 rendering context directly.
  const transfer = transferCanvasToWorker(
    canvas,
    Math.max(1, Math.round(initWidth * initDpr)),
    Math.max(1, Math.round(initHeight * initDpr)),
  );
  const worker = new Worker(WORKER_URL, { type: "module" });
  workerRef = worker;

  if (transfer.displayPaced) {
    onCanvasWorkerFrameDue(canvas, () => {
      if (!isDisposed()) worker.postMessage({ type: "frame-due" });
    });
  }

  if (env) {
    cleanups.push(
      env.services.preferences.subscribe(() => {
        if (!isDisposed()) worker.postMessage({ type: "dark-mode", dark: readDarkMode() });
      }),
    );
    cleanups.push(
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

  const unsubMounts = afpMounts.on((mounts) => {
    if (!isDisposed()) {
      worker.postMessage({ type: "yorefs-sync-mounts", mounts: summarizeMounts(mounts) });
    }
  });
  cleanups.push(unsubMounts);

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
    const parent = launch.ownerWindow?.() ?? undefined;
    const dest = await saveFileDialog({ name, ...(parent ? { parent } : {}) });
    if (!dest || isDisposed()) return;
    await vfs.writeBlob(dest, new Uint8Array(bytes));
  }

  async function handlePickFiles(reqId: number): Promise<void> {
    try {
      const parent = launch.ownerWindow?.() ?? undefined;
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

  let readyResolve!: () => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let isReady = false;

  const parseJsonObj = (raw: string): Record<string, unknown> => {
    try {
      const v: unknown = raw ? JSON.parse(raw) : {};
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  worker.onmessage = (ev: MessageEvent<FromWorkerMsg>) => {
    if (isDisposed()) return;
    const msg = ev.data;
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
        void attachEthernetPort(msg.mac).catch((err: unknown) => {
          console.warn("[aftertalk] vnet attach failed:", err);
        });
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
      case "cursor": {
        const mapped = IMGUI_CURSORS[msg.cursor] ?? "default";
        canvas.cursor(mapped);
        return;
      }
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
        return;
      }
      case "vfs-write": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return;
        const bytes = new Uint8Array(msg.bytes);
        enqueueVfsMutation(async () => {
          await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
          await vfs.writeBlob(path, bytes);
        });
        return;
      }
      case "vfs-delete": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return;
        const xattrDir = aftertalkSavePath(`.xattrs/${msg.relPath}`);
        enqueueVfsMutation(async () => {
          try {
            await vfs.remove(path);
          } catch {
            /* already removed */
          }
          if (xattrDir) {
            try {
              await vfs.remove(xattrDir);
            } catch {
              /* no sidecar xattrs */
            }
          }
        });
        return;
      }
      case "vfs-mkdir": {
        const path = aftertalkSavePath(msg.relPath);
        if (!path) return;
        enqueueVfsMutation(async () => {
          await ensureVfsDir(path);
        });
        return;
      }
      case "vfs-xattr-set": {
        const path = aftertalkXattrPath(msg.relPath, msg.name);
        if (!path) return;
        const bytes = new Uint8Array(msg.bytes);
        enqueueVfsMutation(async () => {
          await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
          await vfs.writeBlob(path, bytes);
        });
        return;
      }
      case "vfs-xattr-delete": {
        const path = aftertalkXattrPath(msg.relPath, msg.name);
        if (!path) return;
        enqueueVfsMutation(async () => {
          try {
            await vfs.remove(path);
          } catch {
            /* already removed */
          }
        });
        return;
      }
      case "yorefs-mount":
        void handleYoreFsMount(msg.reqId, msg.req);
        return;
      case "yorefs-unmount":
        void unmountAfpShare(msg.mountPath).catch((err: unknown) => {
          console.warn("[aftertalk] unmount failed:", err);
        });
        return;
      case "yorefs-reveal":
        void Filer.openFolder({ path: msg.mountPath });
        return;
      case "tcp-connect":
        void handleTcpConnect(msg.connId, msg.host, msg.port);
        return;
      case "tcp-send": {
        const conn = tcpConns.get(msg.connId);
        if (conn?.open) conn.send(new Uint8Array(msg.bytes));
        return;
      }
      case "tcp-close": {
        const conn = tcpConns.get(msg.connId);
        tcpConns.delete(msg.connId);
        conn?.close();
        return;
      }
      case "udp-open":
        udpConns.set(msg.sockId, new Map());
        return;
      case "udp-send":
        void handleUdpSend(msg.sockId, msg.host, msg.port, msg.bytes);
        return;
      case "udp-close": {
        const peers = udpConns.get(msg.sockId);
        udpConns.delete(msg.sockId);
        if (peers) {
          for (const conn of peers.values()) conn.close();
        }
        return;
      }
      case "p2p-start":
        p2pBridge?.start(parseJsonObj(msg.json));
        return;
      case "p2p-update-config":
        p2pBridge?.updateConfig(parseJsonObj(msg.json));
        return;
      case "p2p-stop":
        p2pBridge?.stop();
        return;
      case "p2p-action":
        if (p2pBridge) {
          void p2pBridge.handleAction(parseJsonObj(msg.json)).catch((err: unknown) => {
            console.warn("[aftertalk] P2P action failed:", err);
          });
        }
        return;
      case "p2p-accept-signal":
        if (p2pBridge) {
          void p2pBridge.acceptWebRTCSignal(msg.code).catch((err: unknown) => {
            console.warn("[aftertalk] P2P signal failed:", err);
          });
        }
        return;
      case "clipboard-set":
        void copyText(msg.text);
        return;
      case "download-file":
        void handleDownloadFile(msg.name, msg.bytes).catch((err: unknown) => {
          console.warn("[aftertalk] download save failed:", err);
        });
        return;
      case "pick-files":
        void handlePickFiles(msg.reqId);
        return;
      case "open-url":
        void Surf.openTab({ url: msg.url });
        return;
      case "audio-pcm": {
        try {
          pcm ??= createPcmStream();
          const channels = decodePcmChannels(msg.bytes, msg.channels, msg.bitsPerSample);
          pcm.play(msg.sampleRate || 22050, channels);
        } catch {
          /* ignore audio drop */
        }
        return;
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
        return;
      case "storage-set":
        saveStorageEntry(storageCache, msg.key, msg.value);
        return;
    }
  };

  worker.onerror = (ev: ErrorEvent) => {
    if (isDisposed()) return;
    const message = ev.message || "AfterTalk worker crashed";
    if (!isReady) readyReject(new Error(message));
    else launch.onFailure(message);
  };

  // Input & resize routing
  const localPos = (clientX: number, clientY: number) => {
    const rect = canvas.measure();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };
  const mapButton = (btn: number) => (btn === 2 ? 1 : btn === 1 ? 2 : 0);

  canvas.onPointer((pt) => {
    if (isDisposed()) return;
    const { x, y } = localPos(pt.clientX, pt.clientY);
    if (pt.phase === "move") {
      worker.postMessage({ type: "mouse-move", x, y });
    } else if (pt.phase === "down") {
      canvas.focus();
      canvas.capturePointer(pt.pointerId);
      worker.postMessage({
        type: "mouse-button",
        button: mapButton(pt.button),
        down: true,
        x,
        y,
        ctrl: pt.modifiers.ctrl,
        shift: pt.modifiers.shift,
        alt: pt.modifiers.alt,
        meta: pt.modifiers.meta,
      });
    } else if (pt.phase === "up" || pt.phase === "cancel") {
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

  canvas.onResize((sample) => {
    if (isDisposed() || sample.id !== canvas.id || sample.width <= 0 || sample.height <= 0) return;
    worker.postMessage({
      type: "resize",
      width: Math.round(sample.width),
      height: Math.round(sample.height),
      dpr: readDpr(),
    });
  });

  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> =>
    (disposal ??= (async () => {
      if (disposed) return;
      disposed = true;
      signal.removeEventListener("abort", onAbort);
      abort.abort();
      readyReject(new Error("AfterTalk session closed"));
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

  const onAbort = () => {
    void dispose();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const persistedFiles: WorkerPersistedFile[] = [];
  const extraTransfer: Transferable[] = [];
  for (const file of saved) {
    const copy = file.bytes.slice();
    persistedFiles.push({ path: file.path, bytes: copy.buffer });
    extraTransfer.push(copy.buffer);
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

  const isMacOS =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

  postCanvasToWorker(
    worker,
    transfer,
    {
      type: "init",
      width: initWidth,
      height: initHeight,
      dpr: initDpr,
      darkMode: readDarkMode(),
      isMacOS,
      displayPaced: transfer.displayPaced,
      baseUrl: resolveAfterTalkBaseUrl(launch.url),
      storageSeed: storageCache,
      mounts: summarizeMounts(listAfpMounts()),
      persistedFiles,
      p2pIdentityJson,
      autoStartP2P: Boolean(p2pBridge),
    },
    extraTransfer,
  );

  try {
    await ready;
  } catch (err) {
    await dispose();
    throw err;
  }

  return { dispose };
}
