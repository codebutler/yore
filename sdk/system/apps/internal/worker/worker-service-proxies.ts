// Worker-side host-service proxies installed inside an isolated app worker
// realm (#2703). Binds PageHost, ClipboardHost, StoragePersistence,
// SpeechAudio, WindowEffects, Typography, and the Dialog / Notify /
// Permissions / Screensaver / Packages / Sync / Vnet / AppleTalk / SMB /
// YoreNet / Nostr / Neighbors / Sharing / ShellServer / RemoteDesktop /
// WebStorage / WebRequestLog worker transports over the worker's RPC channel.

import { promiseFrom } from "../../../../std/promise.ts";
import type { Color } from "../../../../std/color.ts";
import { bindClipboardHost, type ClipboardData } from "../../../../platform/clipboard.ts";
import { bindCanvasImageHost } from "../../../../platform/canvas.ts";
import { pngDataUrlFromRgba } from "../../../../platform/pixels-png.ts";
import { bindPageHost } from "../../../../platform/lifecycle.ts";
import { bindPdfExportHost } from "../../../../platform/pdf-export.ts";
import {
  bindServiceStorageHost,
  type ServiceStorageTransaction,
  type ServiceStoreName,
} from "../../../../platform/service-storage-host.ts";
import {
  bindSpeechAudio,
  type SpeechAudio,
  type SpeechPlayback,
} from "../../../../platform/speech.ts";
import { registerWindowEffects } from "../../../../platform/renderer/window-effects.ts";
import {
  configureCoreCodeFont,
  configureCoreCodeSize,
  configureCoreMonoFont,
  configureCoreMonoSize,
} from "../../../../platform/font-assets.ts";
import {
  codeFontId,
  codeFontSizePreference,
  monoFontId,
  monoFontSizePreference,
  setCodeFontId,
  setCodeFontSizePreference,
  setMonoFontId,
  setMonoFontSizePreference,
} from "../../../../platform/mono-font-prefs.ts";
import type {
  InitEnvironment,
  WindowRef,
  WorkerDocumentCallback,
  WorkerDocumentCfg,
  WorkerMailPeer,
  WorkerPeerStanding,
  WorkerPublicIdentity,
  WorkerRemoteDesktopState,
  WorkerScreensaverState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
  WorkerWindowHistoryState,
} from "../../../../gui/internal/app-worker-protocol.ts";
import { setCodeEditorCollaborationWorkerTransport } from "../../../../gui/internal/code-editor-collaboration-transport.ts";
import type { CodeEditorCollaborationId } from "../../../../platform/renderer/code-editor-contract.ts";
import type { Window } from "../../../../gui/internal/widgets/window.ts";
import { Box } from "../../../../gui/internal/widgets/box.ts";
import type { WidgetNode } from "../../../../gui/widget-kernel.ts";
import { providePainterWorkers } from "../../../../gui/internal/painter-workers.ts";
import { bindMeshHost } from "../../../../gui/internal/mesh-host.ts";
import {
  remoteCanvasTransferOf,
  remoteDrawingTargetOf,
} from "../../../../gui/internal/remote-canvas-targets.ts";
import type {
  DrawingFrameTiming,
  DrawingSurfaceEvents,
  DrawingThread,
  PainterWorkerHost,
} from "../../../../platform/drawing/thread.ts";
import type { PixelsSpec } from "../../../../platform/drawing/surfaces.ts";
import type { CanvasPixels } from "../../../../platform/renderer/canvas-values-contract.ts";
import {
  PdfOpenError,
  type PdfDocument,
  type PdfDocumentId,
  type PdfEngine,
  type PdfOutlineEntry,
  type PdfPageSize,
  type PdfTextRun,
} from "../../../../platform/pdf.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
import { property as busProperty } from "../../../bus.ts";
import { bindStoragePersistence } from "../../../storage.ts";
import { setContactsWorkerTransport } from "../../../contacts/internal/transport.ts";
import type { AddressBookCard } from "../../../contacts/internal/model.ts";
import { setPresenceWorkerTransport } from "../../../presence/internal/transport.ts";
import type { RosterEntry } from "../../../presence/internal/roster.ts";
import { setWindowsWorkerTransport } from "../../../windows/internal/transport.ts";
import type { WindowHistory, WindowRevert } from "../../../windows/internal/window-policy-state.ts";
import { setClipboardWorkerTransport } from "../../../clipboard/internal/transport.ts";
import { setAudioWorkerTransport } from "../../../audio/internal/transport.ts";
import { setUrlsWorkerTransport } from "../../../urls/internal/transport.ts";
import { setFileOpenerWorkerTransport } from "../../../files/internal/opener-transport.ts";
import { setDropletWorkerTransport } from "../../../scripting/internal/droplet-transport.ts";
import { setDocumentsWorkerTransport } from "../../../documents/internal/transport.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import { isUnaskedSave, lastSave, noteFailedSave } from "../../../documents/internal/last-save.ts";
import { setDialogWorkerTransport } from "../../../dialog/internal/transport.ts";
import { setNotifyWorkerTransport } from "../../../notify/internal/transport.ts";
import {
  setPermissionsWorkerTransport,
  type SavedPermission,
} from "../../../scripting/internal/permissions.ts";
import {
  setScreensaverWorkerTransport,
  type SaverConfig,
} from "../../../screensaver/internal/policy.ts";
import { setPackagesWorkerTransport } from "../../../packages/internal/transport.ts";
import { CancelError } from "../../../packages/cancel.ts";
import { setSyncWorkerTransport } from "../../../sync/internal/transport.ts";
import { statusProp } from "../../../sync/internal/status.ts";
import { propertyAt } from "../../../../std/record.ts";
import { setTrayWorkerTransport } from "../../../tray/internal/transport.ts";
import type { TrayClickSample, TrayContextSample } from "../../../tray/internal/model.ts";
import { setIdentityWorkerTransport } from "../../../identity/internal/transport.ts";
import type { PublicIdentity } from "../../../identity.ts";
import { setMailWorkerTransport } from "../../../mail/internal/transport.ts";
import { setMailPreviewWorkerTransport } from "../../../mail/internal/preview-transport.ts";
import type { MailItem, MailPeer, SentMail } from "../../../mail.ts";
import type { SignedProof } from "../../../proof.ts";
import { setRoomsWorkerTransport } from "../../../yorenet/internal/rooms-transport.ts";
import { SELF } from "../../../yorenet/internal/fabric.ts";
import type { NeighborMountOutcome } from "../../../neighbors/internal/sources.ts";
import { setTypographyWorkerTransport } from "../../../typography/internal/transport.ts";
import { setVnetWorkerTransport } from "../../../vnet/internal/transport.ts";
import { DEFAULT_CONFIG, type VnetConfig } from "../../../vnet/internal/config.ts";
import { setAppleTalkWorkerTransport } from "../../../appletalk/internal/transport.ts";
import { setSmbWorkerTransport } from "../../../smb/internal/transport.ts";
import { setYoreNetWorkerTransport } from "../../../yorenet/internal/transport.ts";
import { setNostrWorkerTransport } from "../../../nostr/internal/transport.ts";
import { setNeighborsWorkerTransport } from "../../../neighbors/internal/transport.ts";
import type { ShareAnswer } from "../../../sharing.ts";
import { setSharingWorkerTransport } from "../../../sharing/internal/transport.ts";
import { setShellServerWorkerTransport } from "../../../shell-server/internal/transport.ts";
import {
  setRemoteDesktopHostWorkerTransport,
  setRemoteDesktopWorkerTransport,
} from "../../../remote-desktop/internal/transport.ts";
import {
  setWebRequestLogWorkerTransport,
  setWebStorageWorkerTransport,
} from "../../../web/internal/transport.ts";
import { saverOptedOut } from "../../../environment/internal/boot-flags.ts";
import type { PackageInfo } from "../../../packages.ts";
import type { RemovalQuestion } from "../../../packages/internal/removal.ts";
import type { SyncDevice, SyncShare } from "../../../sync.ts";
import type { NostrAccount } from "../../../nostr.ts";
import type { NetFsIdentity } from "../../../neighbors/identity.ts";
import type { RemoteDesktopAvailability } from "../../../remote-desktop.ts";
import type { RequestEntry } from "../../../web/request-log.ts";

export type WorkerRpcCall = <T = unknown>(
  service: string,
  method: string,
  args: readonly unknown[],
) => Promise<T>;

export interface WorkerServiceProxyController {
  readonly pdfEngine: PdfEngine | null;
  serializeDocumentCfg(cfg: DocumentCfg): WorkerDocumentCfg;
  handleSpeechEvent(handle: number, event: "ended" | "error", error?: string): void;
  handleNotifyAction(id: number, label: string): void;
  handleTrayEvent(id: string, event: "click" | "context-menu", sample: unknown): void;
  updateIdentity(identity: WorkerPublicIdentity | null): void;
  updateMailPeers(peers: readonly WorkerMailPeer[]): void;
  handleRoomEvent(roomId: number, event: "join" | "leave", peerId: string): void;
  handleRoomProof(roomId: number, peerId: string, proof: WorkerPeerStanding): void;
  handleRoomMessage(
    roomId: number,
    channel: string,
    binary: boolean,
    from: string,
    data: unknown,
    meta: unknown,
  ): void;
  handlePainterEvent(event: {
    readonly hostId: number;
    readonly event: "message" | "error" | "idle" | "committed";
    readonly surfaceId?: number;
    readonly data?: JsonValue;
    readonly message?: string;
    readonly timing?: DrawingFrameTiming;
  }): void;
  handleMeshEvent(meshId: number, event: "failed", message: string): void;
  handlePdfPassword(requestId: number, retry: boolean): void;
  handleDocumentOpen(openId: number, path: string): void;
  handleDocumentCallback(callback: WorkerDocumentCallback): Promise<unknown>;
  handleCodeEditorCollabUpdate(id: string, update: Uint8Array): void;
  handleCodeEditorCollabAwareness(id: string, cursor: unknown, yoreSelections: unknown): void;
  updateScreensaverState(state: WorkerScreensaverState): void;
  updateVnetState(state: WorkerVnetState): void;
  updateVnetStatus(status: unknown): void;
  updateYorenetRelayCount(count: number): void;
  updateRemoteDesktopState(state: WorkerRemoteDesktopState): void;
  handleWebRequestLog(
    snapshot: WorkerWebRequestLogSnapshot,
    entry: WorkerWebRequestLogEntry | null,
    notify: boolean,
  ): void;
  syncTypographyFromStorage(): void;
  release(): void;
}

export function installWorkerServiceProxies(options: {
  readonly environment: InitEnvironment;
  readonly call: WorkerRpcCall;
  readonly windowRefOf: (win: Window | null | undefined) => WindowRef | null;
  readonly windowByRef: (ref: WindowRef) => Window | null;
  readonly frontmostWindow: () => Window | null;
  readonly windowRefForNode: (node: WidgetNode) => { ref: WindowRef; flush: () => void } | null;
  readonly syncAudio?: {
    readonly now: () => number;
    readonly spectrum: () => number[];
    readonly waveform: () => number[];
  };
  readonly unavailable: (what: string) => Error;
}): WorkerServiceProxyController {
  const {
    environment,
    call,
    windowRefOf,
    windowByRef,
    frontmostWindow,
    windowRefForNode,
    syncAudio,
    unavailable,
  } = options;
  const callVoid = async (service: string, method: string, args: unknown[]): Promise<void> => {
    await call(service, method, args);
  };
  const cleanups: Array<() => void> = [];

  // ── PageHost (enables boot flags like saverOptedOut) ──────────────────
  cleanups.push(
    bindPageHost({
      origin: () => environment.pageOrigin,
      href: () => environment.pageHref,
      search: () => environment.pageSearch,
      isAutomated: () => environment.automated,
      reload: () => {
        throw unavailable("page.reload");
      },
      replaceUrl: () => {
        throw unavailable("page.replaceUrl");
      },
      onFault: () => () => {},
    }),
  );

  // ── ClipboardHost ─────────────────────────────────────────────────────
  cleanups.push(
    bindClipboardHost({
      readText: () => call<string | null>("clipboard", "readText", []),
      readRich: () =>
        call<{ readonly text: string; readonly html: string } | null>("clipboard", "readRich", []),
      writeText: (text) => call<boolean>("clipboard", "writeText", [text]),
      writeTextOrThrow: (text) => callVoid("clipboard", "writeTextOrThrow", [text]),
      writeRich: (text, html) => call<boolean>("clipboard", "writeRich", [text, html]),
      readImage: () => call<Uint8Array | null>("clipboard", "readImage", []),
      writeImage: (png) => call<boolean>("clipboard", "writeImage", [png]),
      readData: () => call<ClipboardData | null>("clipboard", "readData", []),
      holdsSecret: () => call<boolean>("clipboard", "holdsSecret", []),
      writeData: (data) => call<boolean>("clipboard", "writeData", [data]),
    }),
  );
  cleanups.push(
    setClipboardWorkerTransport({
      copyText: (text) => callVoid("clipboard", "copyText", [text]),
    }),
  );

  // ── PdfExportHost (routes PDF generation to main) ─────────────────────
  cleanups.push(
    bindPdfExportHost({
      text: (text) => call<Blob>("pdfExport", "text", [text]),
      sheet: (sheet) => call<Blob>("pdfExport", "sheet", [sheet]),
      imageSources: (sources) => call<Blob>("pdfExport", "imageSources", [[...sources]]),
    }),
  );

  // ── CanvasImageHost (`measureImage` via main; `dataUrlFromPixels` pure) ─
  cleanups.push(
    bindCanvasImageHost({
      dataUrlFromPixels: (data) => pngDataUrlFromRgba(data.width, data.height, data.data),
      measureImage: (src) =>
        call<{ width: number; height: number }>("canvasImage", "measureImage", [src]),
    }),
  );

  // ── Audio beep/tone, URL dispatch, file opener & droplet transports ───
  if (environment.hasAudio !== false) {
    cleanups.push(
      setAudioWorkerTransport({
        beep: (opts) => {
          void call("audio", "beep", [opts ?? {}]).catch(() => undefined);
        },
        tone: (opts) => {
          void call("audio", "tone", [opts ?? {}]).catch(() => undefined);
        },
        ...(syncAudio
          ? {
              now: () => syncAudio.now(),
              spectrum: () => syncAudio.spectrum(),
              waveform: () => syncAudio.waveform(),
            }
          : {}),
      }),
    );
  }
  cleanups.push(
    setUrlsWorkerTransport({
      dispatchUrl: (raw) => call<boolean>("urls", "dispatchUrl", [raw]),
      openWebUrl: (raw) => call<boolean>("urls", "openWebUrl", [raw]),
      openLinkUrl: (href) => call<boolean>("urls", "openLinkUrl", [href]),
    }),
  );
  cleanups.push(
    setFileOpenerWorkerTransport({
      openEntry: (entry, parent) => {
        const parentRef = parent && typeof parent === "object" ? windowRefOf(parent) : null;
        return call("files", "openEntry", [entry ?? null, parentRef]);
      },
      openEntryWith: (appId, entry, parent) => {
        const parentRef = parent && typeof parent === "object" ? windowRefOf(parent) : null;
        return call("files", "openEntryWith", [appId, entry ?? null, parentRef]);
      },
    }),
  );
  cleanups.push(
    setDropletWorkerTransport({
      saveAsDroplet: (inode) => call<string>("droplets", "saveAsDroplet", [inode]),
      noteScriptEdited: async (fileId, from, to, libraries) => {
        await call("droplets", "noteScriptEdited", [fileId, from, to, libraries]);
      },
      noteAppMade: async (id, project, libraries, from) => {
        await call("droplets", "noteAppMade", [id, project, libraries, from]);
      },
      // Not known is not written here: the user is asked.
      wasWrittenHere: (source) =>
        call<boolean>("droplets", "wasWrittenHere", [source]).catch(() => false),
    }),
  );

  // ── StoragePersistence ────────────────────────────────────────────────
  cleanups.push(
    bindStoragePersistence({
      persisted: () => call<boolean | null>("storage", "persisted", []),
      persist: () => call<boolean | null>("storage", "persist", []),
    }),
  );

  // ── ServiceStorageHost (programDatabase: beacon, chat, …) ────────────
  cleanups.push(
    bindServiceStorageHost({
      async transaction(database, stores, _mode, operation) {
        const ops: Array<{
          readonly op: "put" | "delete" | "clear";
          readonly store: ServiceStoreName;
          readonly key?: string;
          readonly value?: unknown;
        }> = [];
        const cleared = new Set<ServiceStoreName>();
        const puts = new Map<ServiceStoreName, Map<string, unknown>>();
        const deletes = new Map<ServiceStoreName, Set<string>>();
        const tx: ServiceStorageTransaction = {
          async get(store, key) {
            const storePuts = puts.get(store);
            if (storePuts?.has(key)) return storePuts.get(key) ?? null;
            if (deletes.get(store)?.has(key) || cleared.has(store)) return null;
            return call("serviceStorage", "get", [database, store, key]);
          },
          put(store, key, value) {
            ops.push({ op: "put", store, key, value });
            deletes.get(store)?.delete(key);
            let storePuts = puts.get(store);
            if (!storePuts) {
              storePuts = new Map();
              puts.set(store, storePuts);
            }
            storePuts.set(key, value);
            return Promise.resolve();
          },
          delete(store, key) {
            ops.push({ op: "delete", store, key });
            puts.get(store)?.delete(key);
            let storeDeletes = deletes.get(store);
            if (!storeDeletes) {
              storeDeletes = new Set();
              deletes.set(store, storeDeletes);
            }
            storeDeletes.add(key);
            return Promise.resolve();
          },
          clear(store) {
            ops.push({ op: "clear", store });
            cleared.add(store);
            puts.delete(store);
            deletes.delete(store);
            return Promise.resolve();
          },
          async entries(store, prefix) {
            const merged = new Map<string, unknown>();
            if (!cleared.has(store)) {
              const base = await call<[string, unknown][]>("serviceStorage", "entries", [
                database,
                store,
                prefix ?? null,
              ]);
              for (const [k, v] of base) merged.set(k, v);
            }
            const storeDeletes = deletes.get(store);
            if (storeDeletes) {
              for (const k of storeDeletes) merged.delete(k);
            }
            const storePuts = puts.get(store);
            if (storePuts) {
              for (const [k, v] of storePuts) {
                if (prefix === undefined || k.startsWith(prefix)) merged.set(k, v);
              }
            }
            return [...merged.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          },
        };
        const result = await operation(tx);
        if (ops.length > 0) {
          await call("serviceStorage", "commit", [database, [...stores], ops]);
        }
        return result;
      },
    }),
  );

  // ── SpeechAudio (only when the host actually bound an audio backend) ──
  let nextSpeechHandle = 0;
  const speechCallbacks = new Map<
    number,
    { onEnded: () => void; onError: (error: unknown) => void }
  >();
  if (environment.speechAudio)
    cleanups.push(
      bindSpeechAudio((): SpeechAudio => {
        const voiceId = ++nextSpeechHandle;
        let activePlayHandle: number | null = null;
        let disposed = false;
        return {
          state: () => (disposed ? "closed" : "running"),
          currentTime: () => performance.now() / 1000,
          waveform: () => null,
          resume: () => callVoid("speech", "resume", [voiceId]),
          unlock: () => {
            void call("speech", "unlock", [voiceId]).catch(() => undefined);
          },
          play(pcm, sampleRate, rate, lowpass, onStart, onEnded, onError): SpeechPlayback {
            const handle = ++nextSpeechHandle;
            activePlayHandle = handle;
            const samples = pcm instanceof Float32Array ? pcm : new Float32Array(pcm);
            const duration = sampleRate > 0 && rate > 0 ? samples.length / sampleRate / rate : 0;
            const startedAt = performance.now() / 1000;
            speechCallbacks.set(handle, {
              onEnded: () => {
                if (activePlayHandle === handle) activePlayHandle = null;
                onEnded();
              },
              onError: (err) => {
                if (activePlayHandle === handle) activePlayHandle = null;
                onError(err);
              },
            });
            onStart(duration);
            void call("speech", "play", [
              voiceId,
              handle,
              samples,
              sampleRate,
              rate,
              lowpass ?? null,
            ]).catch((error: unknown) => {
              const cb = speechCallbacks.get(handle);
              speechCallbacks.delete(handle);
              if (activePlayHandle === handle) activePlayHandle = null;
              cb?.onError(error);
            });
            return {
              duration,
              startedAt,
              stop: () => {
                speechCallbacks.delete(handle);
                if (activePlayHandle === handle) activePlayHandle = null;
                void call("speech", "stop", [voiceId, handle]).catch(() => undefined);
              },
              disconnect: () => {
                speechCallbacks.delete(handle);
              },
            };
          },
          dispose: () => {
            if (disposed) return;
            disposed = true;
            if (activePlayHandle !== null) {
              speechCallbacks.delete(activePlayHandle);
              activePlayHandle = null;
            }
            void call("speech", "dispose", [voiceId]).catch(() => undefined);
          },
        };
      }),
    );

  // ── Dialog transport ──────────────────────────────────────────────────
  const plainDialogOpts = (opts: {
    parent?: Window | null;
    owner?: Window | null;
    signal?: AbortSignal;
    [key: string]: unknown;
  }): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(opts)) {
      if (key === "parent" || key === "owner" || key === "signal") continue;
      if (value !== undefined) out[key] = value;
    }
    const parentRef = windowRefOf(opts.parent);
    if (parentRef !== null) out.parentRef = parentRef;
    const ownerRef = windowRefOf(opts.owner);
    if (ownerRef !== null) out.ownerRef = ownerRef;
    return out;
  };
  const abortable = <T>(
    signal: AbortSignal | undefined,
    fallback: T,
    run: () => Promise<T>,
  ): Promise<T> => {
    if (signal?.aborted) return Promise.resolve(fallback);
    if (!signal) return run();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        resolve(fallback);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      run().then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve host RPC rejection.
          reject(error);
        },
      );
    });
  };
  cleanups.push(
    setDialogWorkerTransport({
      alert: (message, opts) =>
        abortable(opts.signal, undefined, () =>
          callVoid("dialog", "alert", [message, plainDialogOpts(opts as Record<string, unknown>)]),
        ),
      confirm: (message, opts) =>
        abortable(opts.signal, false, () =>
          call<boolean>("dialog", "confirm", [
            message,
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      message: (message, opts) =>
        abortable(opts.signal, null, () =>
          call<string | null>("dialog", "message", [
            message,
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      prompt: (message, opts) =>
        abortable(opts.signal, null, () =>
          call<string | null>("dialog", "prompt", [
            message,
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      openFile: (opts) =>
        abortable(opts.signal, null, () =>
          call<string | null>("dialog", "openFile", [
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      openFiles: (opts) =>
        abortable(opts.signal, null, () =>
          call<string[] | null>("dialog", "openFiles", [
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      openFolder: (opts) =>
        abortable(opts.signal, null, () =>
          call<string | null>("dialog", "openFolder", [
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
      saveFile: (opts) =>
        abortable(opts.signal, null, () =>
          call<string | null>("dialog", "saveFile", [
            plainDialogOpts(opts as Record<string, unknown>),
          ]),
        ),
    }),
  );

  // ── Notify transport ──────────────────────────────────────────────────
  let nextNotifyId = 0;
  const notifyActions = new Map<number, (label: string) => void>();
  cleanups.push(
    setNotifyWorkerTransport({
      show(text, opts, onAction) {
        const id = ++nextNotifyId;
        if (onAction) notifyActions.set(id, onAction);
        void call("notify", "show", [id, text, opts, Boolean(onAction)]).catch(() => {
          notifyActions.delete(id);
        });
        return {
          dismiss: () => {
            notifyActions.delete(id);
            void call("notify", "dismiss", [id]).catch(() => undefined);
          },
        };
      },
      progress(text, opts, onAction) {
        const id = ++nextNotifyId;
        if (onAction) notifyActions.set(id, onAction);
        void call("notify", "progress", [id, text, opts, Boolean(onAction)]).catch(() => {
          notifyActions.delete(id);
        });
        return {
          update: (progress) => {
            void call("notify", "progressUpdate", [id, progress]).catch(() => undefined);
          },
          done: (finalText) => {
            notifyActions.delete(id);
            void call("notify", "progressDone", [id, finalText ?? null]).catch(() => undefined);
          },
          dismiss: () => {
            notifyActions.delete(id);
            void call("notify", "dismiss", [id]).catch(() => undefined);
          },
        };
      },
    }),
  );

  // ── Scripting permissions transport ───────────────────────────────────
  cleanups.push(
    setPermissionsWorkerTransport({
      loadPermissions: () =>
        call<Array<{ appId: string; value: SavedPermission }>>("permissions", "load", []),
      setPermission: (appId, value) => callVoid("permissions", "set", [appId, value]),
    }),
  );

  // ── Screensaver transport (mirrored sync reads + RPC writes) ──────────
  let screensaverState: {
    timeoutSec: number | null;
    enabled: Record<string, boolean>;
    locks: boolean;
    active: boolean;
  } = {
    timeoutSec: environment.screensaver.config.timeoutSec,
    enabled: { ...environment.screensaver.config.enabled },
    locks: environment.screensaver.config.locks,
    active: environment.screensaver.active,
  };
  cleanups.push(
    setScreensaverWorkerTransport({
      getConfig: (): SaverConfig => ({
        timeoutSec: screensaverState.timeoutSec,
        enabled: { ...screensaverState.enabled },
        locks: screensaverState.locks,
      }),
      setConfig: (partial) => {
        if (partial.timeoutSec !== undefined) screensaverState.timeoutSec = partial.timeoutSec;
        if (partial.locks !== undefined) screensaverState.locks = partial.locks;
        if (partial.enabled) {
          for (const [id, on] of Object.entries(partial.enabled)) screensaverState.enabled[id] = on;
        }
        void call("screensaver", "setConfig", [partial]).catch(() => undefined);
      },
      previewSaver: (id) => {
        if (screensaverState.active || saverOptedOut()) return false;
        void call("screensaver", "preview", [id]).catch(() => undefined);
        return true;
      },
      activateSaver: (id) => {
        if (screensaverState.active || saverOptedOut()) return;
        void call("screensaver", "activate", [id]).catch(() => undefined);
      },
      lockScreen: () => {
        if (screensaverState.active || saverOptedOut()) return;
        void call("screensaver", "lock", []).catch(() => undefined);
      },
      allowSaver: (id, ask) => call<boolean>("screensaver", "allow", [id, ask]),
    }),
  );

  // ── Packages transport ────────────────────────────────────────────────
  const checkPackageCancel = (res: unknown): unknown => {
    if (
      res &&
      typeof res === "object" &&
      (res as { __yorePackageCancel?: unknown }).__yorePackageCancel === true
    ) {
      const cancel = res as { pkgId: string; installed?: readonly string[] };
      throw new CancelError(cancel.pkgId, cancel.installed ?? []);
    }
    return res;
  };
  cleanups.push(
    setPackagesWorkerTransport({
      packages: (options) => call<PackageInfo[]>("packages", "list", [options?.offline === true]),
      install: (id) => call<boolean>("packages", "install", [id]),
      remove: (id, told) => call<boolean | RemovalQuestion>("packages", "remove", [id, told]),
      ensureDisc: async (id) =>
        checkPackageCancel(await call("packages", "ensureDisc", [id])) as string,
      ensurePackage: async (id) =>
        checkPackageCancel(await call("packages", "ensurePackage", [id])) as string | null,
      ensureApp: async (appId) =>
        checkPackageCancel(await call("packages", "ensureApp", [appId])) as {
          [id: string]: string;
        },
    }),
  );

  // ── Sync transport ────────────────────────────────────────────────────
  cleanups.push(
    setSyncWorkerTransport({
      shares: () => call<SyncShare[]>("sync", "shares", []),
      createShare: (name, opts) =>
        call<SyncShare>("sync", "createShare", [
          name,
          opts?.localRoot ? { localRoot: opts.localRoot } : {},
        ]),
      joinShare: (inviteLink, opts) =>
        call<SyncShare>("sync", "joinShare", [
          inviteLink,
          opts?.localRoot ? { localRoot: opts.localRoot } : {},
        ]),
      invite: (id, opts) =>
        call<string>("sync", "invite", opts?.readOnly ? [id, { readOnly: true }] : [id]),
      leaveShare: (id) => callVoid("sync", "leaveShare", [id]),
      setSharePaused: (id, paused) => callVoid("sync", "setSharePaused", [id, paused]),
      answer: (id, question, answer) => callVoid("sync", "answer", [id, question, answer]),
      moveShare: (id, folder) => callVoid("sync", "moveShare", [id, folder]),
      setShareOfflineRelay: (id, enabled) =>
        callVoid("sync", "setShareOfflineRelay", [id, enabled]),
      devices: () => call<SyncDevice[]>("sync", "devices", []),
      joinFromDevice: (deviceId, roomId, opts) =>
        call<SyncShare>("sync", "joinFromDevice", [
          deviceId,
          roomId,
          opts?.localRoot ? { localRoot: opts.localRoot } : {},
        ]),
      pathState: (path) => propertyAt(statusProp.get().pathStates, path) ?? "idle",
    }),
  );

  // ── WindowEffects availability mirror ─────────────────────────────────
  cleanups.push(
    registerWindowEffects({
      sheet: () => promiseFrom(() => false),
      hostsEnabled: () => environment.effectsAvailable,
      flip: (_windows, _target, _direction, onComplete) => {
        onComplete();
      },
      genieMinimize: () => promiseFrom(() => false),
      genieRestore: () => promiseFrom(() => false),
      dissolve: () => {},
      reveal: () => promiseFrom(() => false),
      morphResize: (_window, apply) =>
        promiseFrom(() => {
          apply();
        }),
      wobble: () => null,
    }),
  );

  // ── Typography transport + initial font-assets sync ───────────────────
  const syncTypographyFromStorage = (): void => {
    configureCoreMonoFont(monoFontId());
    configureCoreCodeFont(codeFontId());
    configureCoreMonoSize(monoFontSizePreference());
    configureCoreCodeSize(codeFontSizePreference());
  };
  syncTypographyFromStorage();
  cleanups.push(
    setTypographyWorkerTransport({
      setSystemMonoFont: async (id) => {
        await callVoid("typography", "setMonoFont", [id]);
        setMonoFontId(id);
        configureCoreMonoFont(id);
      },
      setSystemCodeFont: async (id) => {
        await callVoid("typography", "setCodeFont", [id]);
        setCodeFontId(id);
        configureCoreCodeFont(id);
      },
      setSystemMonoSize: async (size) => {
        await callVoid("typography", "setMonoSize", [size]);
        setMonoFontSizePreference(size);
        configureCoreMonoSize(size);
      },
      setSystemCodeSize: async (size) => {
        await callVoid("typography", "setCodeSize", [size]);
        setCodeFontSizePreference(size);
        configureCoreCodeSize(size);
      },
    }),
  );

  // ── Virtual Network (vnet) transport ──────────────────────────────────
  const defaultVnetStatus = () => ({
    enabled: false,
    gateway: null,
    gateway6: null,
    prefix6: "fdcb:0:0:2::/64",
    gateway6Auto: true,
    identityAddress: null,
    dhcpServerEnabled: DEFAULT_CONFIG.dhcpServerEnabled,
    routerAdvertisementsEnabled: DEFAULT_CONFIG.routerAdvertisementsEnabled,
    wan6: "fdcb:0:0:2::2",
    cidr: DEFAULT_CONFIG.gatewayCidr,
    ports: [],
    hostStation: null,
    services: [],
    leases: [],
    wan: null,
    wanError: null,
    yore6: null,
  });
  let vnetConfig: VnetConfig = environment.vnet?.config
    ? ({ ...(environment.vnet.config as VnetConfig) } as VnetConfig)
    : { ...DEFAULT_CONFIG };
  let vnetStatus: unknown = environment.vnet?.status ?? defaultVnetStatus();
  const applyVnetState = (next: WorkerVnetState): void => {
    if (next.config && typeof next.config === "object")
      vnetConfig = { ...(next.config as VnetConfig) };
    if (next.status !== undefined) vnetStatus = next.status;
  };
  cleanups.push(
    setVnetWorkerTransport({
      getConfig: () => ({ ...vnetConfig }),
      isEnabled: () => Boolean((vnetStatus as { enabled?: unknown } | null)?.enabled),
      getStatus: () => vnetStatus,
      setConfig: async (next) => {
        const updated = await call<WorkerVnetState | undefined>("vnet", "setConfig", [next]);
        if (updated) applyVnetState(updated);
      },
      enable: async (opts) => {
        const updated = await call<WorkerVnetState | undefined>("vnet", "enable", [opts ?? {}]);
        if (updated) applyVnetState(updated);
      },
      disable: async (opts) => {
        const updated = await call<WorkerVnetState | undefined>("vnet", "disable", [opts ?? {}]);
        if (updated) applyVnetState(updated);
      },
      applyWanPrefs: async (prefs) => {
        const res = await call<{ error: string | null; state?: WorkerVnetState }>(
          "vnet",
          "applyWanPrefs",
          [prefs],
        );
        if (res.state) applyVnetState(res.state);
        return res.error;
      },
    }),
  );

  // ── AppleTalk & SMB write-stop confirmation transports ────────────────
  cleanups.push(
    setAppleTalkWorkerTransport({
      confirmMacWritesStop: (action) => call<boolean>("appletalk", "confirmWritesStop", [action]),
      storeMacWrites: () => callVoid("appletalk", "storeWrites", []),
    }),
  );
  cleanups.push(
    setSmbWorkerTransport({
      confirmSmbWritesStop: (action) => call<boolean>("smb", "confirmWritesStop", [action]),
      storeSmbWrites: () => callVoid("smb", "storeWrites", []),
    }),
  );

  // ── YoreNet fabric transport ──────────────────────────────────────────
  let yorenetRelayCount = environment.yorenetRelayCount;
  cleanups.push(
    setYoreNetWorkerTransport({
      ensureOnline: () => callVoid("yorenet", "ensureOnline", []),
      disconnect: () => callVoid("yorenet", "disconnect", []),
      getRelayCount: () => yorenetRelayCount,
      noteActivity: (direction) => {
        void call("yorenet", "noteActivity", [direction ?? null]).catch(() => undefined);
      },
    }),
  );

  // ── Nostr transport ───────────────────────────────────────────────────
  cleanups.push(
    setNostrWorkerTransport({
      account: () => call<NostrAccount>("nostr", "account", []),
    }),
  );

  // ── Neighbors identity / sharing / volume transport ───────────────────
  cleanups.push(
    setNeighborsWorkerTransport({
      getIdentity: () => call<NetFsIdentity>("neighbors", "getIdentity", []),
      setHostname: (name) => call<NetFsIdentity>("neighbors", "setHostname", [name]),
      getSharedPaths: () => call<string[]>("neighbors", "getSharedPaths", []),
      getSharingEnabled: () => call<boolean>("neighbors", "getSharingEnabled", []),
      setSharingEnabled: (enabled) => call<boolean>("neighbors", "setSharingEnabled", [enabled]),
      setMachinesMayChange: (path, on) => callVoid("neighbors", "setMachinesMayChange", [path, on]),
      mountVolume: (path, opts) =>
        call<NeighborMountOutcome>("neighbors", "mountVolume", [
          path,
          {
            ...(opts?.holder ? { holder: opts.holder } : {}),
            ...(opts?.prompt !== undefined ? { prompt: opts.prompt } : {}),
            ...(opts?.signInAs ? { signInAs: true } : {}),
          },
        ]),
      unmountVolume: (path, opts) =>
        callVoid("neighbors", "unmountVolume", [path, opts?.holder ? { holder: opts.holder } : {}]),
    }),
  );

  // ── Sharing service transport ─────────────────────────────────────────
  cleanups.push(
    setSharingWorkerTransport({
      computerName: () => call<string>("sharing", "computerName", []),
      setComputerName: (name) => call<"saved" | "empty">("sharing", "setComputerName", [name]),
      setFileSharing: (on) => callVoid("sharing", "setFileSharing", [on]),
      shareFolder: (path) => call<ShareAnswer>("sharing", "shareFolder", [path]),
      unshareFolder: (path) => callVoid("sharing", "unshareFolder", [path]),
      setWebServing: (on) => callVoid("sharing", "setWebServing", [on]),
      setShellServing: (on) => callVoid("sharing", "setShellServing", [on]),
    }),
  );

  // ── Remote Desktop policy + host transports ───────────────────────────
  let remoteDesktopState: WorkerRemoteDesktopState = {
    availability: environment.remoteDesktop.availability,
    remoteControlActive: environment.remoteDesktop.remoteControlActive,
    sessions: [...environment.remoteDesktop.sessions],
  };
  const remoteAvailabilityListeners = new Set<() => void>();
  cleanups.push(
    setShellServerWorkerTransport({
      forgetPeer: (pubkey) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("shellServer", "forgetPeer", [pubkey]).catch(() => undefined);
        return true;
      },
    }),
  );
  cleanups.push(
    setRemoteDesktopWorkerTransport({
      availability: () => remoteDesktopState.availability as RemoteDesktopAvailability,
      onAvailabilityChanged: (listener) => {
        remoteAvailabilityListeners.add(listener);
        return () => {
          remoteAvailabilityListeners.delete(listener);
        };
      },
      setEnabled: (on) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("remoteDesktop", "setEnabled", [on]).catch(() => undefined);
        return true;
      },
      setClipboardSync: (mode) => {
        if (remoteDesktopState.remoteControlActive) return false;
        if (!["off", "host-to-client", "client-to-host", "bidirectional"].includes(mode))
          return false;
        void call("remoteDesktop", "setClipboardSync", [mode]).catch(() => undefined);
        return true;
      },
      setMaxViewers: (count) => {
        if (remoteDesktopState.remoteControlActive) return false;
        if (!Number.isSafeInteger(count) || count < 1 || count > 8) return false;
        void call("remoteDesktop", "setMaxViewers", [count]).catch(() => undefined);
        return true;
      },
      setAllowResize: (on) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("remoteDesktop", "setAllowResize", [on]).catch(() => undefined);
        return true;
      },
      setAudioEnabled: (on) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("remoteDesktop", "setAudioEnabled", [on]).catch(() => undefined);
        return true;
      },
      setAllowPointerLock: (on) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("remoteDesktop", "setAllowPointerLock", [on]).catch(() => undefined);
        return true;
      },
      forgetPeer: (pubkey) => {
        if (remoteDesktopState.remoteControlActive) return false;
        void call("remoteDesktop", "forgetPeer", [pubkey]).catch(() => undefined);
        return true;
      },
    }),
  );
  cleanups.push(
    setRemoteDesktopHostWorkerTransport({
      activeSessions: () => [...remoteDesktopState.sessions],
      createInvite: () => call<string>("remoteDesktop", "createInvite", []),
      stopSession: (sid) => {
        remoteDesktopState = {
          ...remoteDesktopState,
          sessions: sid ? remoteDesktopState.sessions.filter((s) => s.sid !== sid) : [],
        };
        void call("remoteDesktop", "stopSession", [sid ?? null]).catch(() => undefined);
      },
    }),
  );

  // ── Web Storage & Request Log transports ──────────────────────────────
  cleanups.push(
    setWebStorageWorkerTransport({
      kvGet: (key) => call("webStorage", "kvGet", [key]),
      kvSet: (key, value) => callVoid("webStorage", "kvSet", [key, value]),
      kvKeep: (writes) => callVoid("webStorage", "kvKeep", [writes]),
      kvDelete: (key) => callVoid("webStorage", "kvDelete", [key]),
      kvClear: () => callVoid("webStorage", "kvClear", []),
      kvSnapshot: () => call<Record<string, unknown>>("webStorage", "kvSnapshot", []),
      kvVersions: (key) =>
        call<Array<{ ts: number; value: unknown }>>("webStorage", "kvVersions", [key]),
      kvVersionedKeys: () => call<string[]>("webStorage", "kvVersionedKeys", []),
      kvRestore: (key, value) => callVoid("webStorage", "kvRestore", [key, value]),
      kvDeleteVersions: (key) => callVoid("webStorage", "kvDeleteVersions", [key]),
    }),
  );
  let webLogState: WorkerWebRequestLogSnapshot = environment.webRequestLog
    ? {
        log: [...environment.webRequestLog.log],
        stats: { ...environment.webRequestLog.stats },
      }
    : { log: [], stats: { total: 0, last: null, peerCount: 0 } };
  const webLogListeners = new Set<(entry: RequestEntry | null) => void>();
  cleanups.push(
    setWebRequestLogWorkerTransport({
      getLog: () => webLogState.log.map((entry) => ({ ...entry })),
      getStats: () => ({
        total: webLogState.stats.total,
        last: webLogState.stats.last ? { ...webLogState.stats.last } : null,
        peerCount: webLogState.stats.peerCount,
      }),
      clearLog: () => {
        webLogState = { log: [], stats: { total: 0, last: null, peerCount: 0 } };
        void call("webLog", "clear", []).catch(() => undefined);
        for (const fn of Array.from(webLogListeners)) {
          try {
            fn(null);
          } catch (error) {
            console.warn("[net-web/request-log] subscriber threw:", error);
          }
        }
      },
      subscribe: (fn) => {
        const wasEmpty = webLogListeners.size === 0;
        webLogListeners.add(fn);
        if (wasEmpty) void call("webLog", "subscribe", [true]).catch(() => undefined);
        return () => {
          const removed = webLogListeners.delete(fn);
          if (removed && webLogListeners.size === 0)
            void call("webLog", "subscribe", [false]).catch(() => undefined);
          return removed;
        };
      },
    }),
  );

  // ── Contacts transport ────────────────────────────────────────────────
  cleanups.push(
    setContactsWorkerTransport({
      load: () => call<AddressBookCard[]>("contacts", "load", []),
      upsert: (card) => call<AddressBookCard>("contacts", "upsert", [card]),
      remove: (cardId) => callVoid("contacts", "remove", [cardId]),
    }),
  );

  // ── Presence transport (reads live bridged `yore.presence.buddies`) ───
  const presenceBuddies = busProperty<RosterEntry[]>("yore.presence.buddies", []);
  cleanups.push(
    setPresenceWorkerTransport({
      getRoster: () => presenceBuddies.get().map((entry) => ({ ...entry })),
      getByPubkey: (pubkey) => {
        if (!pubkey) return null;
        return presenceBuddies.get().find((entry) => entry.pubkey === pubkey) ?? null;
      },
      findPeerByPubkey: (pubkey) => {
        if (!pubkey) return null;
        return presenceBuddies.get().find((entry) => entry.pubkey === pubkey)?.peerId ?? null;
      },
      getRecord: (peerId) => {
        if (!peerId) return null;
        return presenceBuddies.get().find((entry) => entry.peerId === peerId) ?? null;
      },
      recordsForPeer: (peerId) => {
        if (!peerId) return [];
        return presenceBuddies.get().filter((entry) => entry.peerId === peerId);
      },
    }),
  );

  // ── Window actions & policy transport ─────────────────────────────────
  const windowHistories = new Map<
    WindowRef,
    { readonly history: WindowHistory; readonly unsub: () => void }
  >();
  const windowHistoryEditWired = new WeakSet<Window>();
  const windowReverts = new Map<WindowRef, WindowRevert>();
  const windowOwners = new WeakMap<Window, Window>();
  const snapshotHistory = (history: WindowHistory): WorkerWindowHistoryState => ({
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
    hasTimeline: typeof history.timeline === "function",
    ...(typeof history.timeline === "function" ? { timeline: history.timeline() } : {}),
    hasJumpTo: typeof history.jumpTo === "function",
    hasRecord: typeof history.record === "function",
  });
  cleanups.push(
    setWindowsWorkerTransport({
      showWindowGroup: (win, opts) => {
        const ref = windowRefOf(win);
        if (ref !== null)
          void call("windows", "showGroup", [ref, opts ?? {}]).catch(() => undefined);
      },
      hideWindowGroup: (win, opts) => {
        const ref = windowRefOf(win);
        if (ref !== null)
          void call("windows", "hideGroup", [ref, opts ?? {}]).catch(() => undefined);
      },
      destroyWindowGroup: (win, opts) => {
        const ref = windowRefOf(win);
        if (ref !== null)
          void call("windows", "destroyGroup", [ref, opts ?? {}]).catch(() => undefined);
      },
      closeWindow: (win, opts) => {
        const ref = windowRefOf(win);
        if (ref === null) return Promise.resolve(false);
        return call<boolean>("windows", "closeWindow", [ref, opts ?? {}]);
      },
      showSingleWindow: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("windows", "showSingle", [ref]).catch(() => undefined);
      },
      hideSingleWindow: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("windows", "hideSingle", [ref]).catch(() => undefined);
      },
      requestAttention: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("windows", "requestAttention", [ref]).catch(() => undefined);
      },
      setWindowDirty: (win, dirty) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("windows", "setDirty", [ref, dirty]).catch(() => undefined);
      },
      frontmostAppWindow: (_app) => frontmostWindow(),
      setOwner: (owned, owner, opts) => {
        windowOwners.set(owned, owner);
        const ownedRef = windowRefOf(owned);
        const ownerRef = windowRefOf(owner);
        if (ownedRef !== null && ownerRef !== null) {
          void call("windows", "setOwner", [ownedRef, ownerRef, opts ?? {}]).catch(() => undefined);
        }
      },
      ownerOf: (win) => windowOwners.get(win) ?? null,
      bringToFront: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("windows", "bringToFront", [ref]).catch(() => undefined);
      },
      setWindowHistory: (win, history) => {
        const ref = windowRefOf(win);
        if (ref === null) return;
        const prev = windowHistories.get(ref);
        if (prev) {
          prev.unsub();
          windowHistories.delete(ref);
        }
        if (!history) {
          win.editOperations([]);
          void call("windows", "setHistory", [ref, null]).catch(() => undefined);
          return;
        }
        if (!windowHistoryEditWired.has(win)) {
          windowHistoryEditWired.add(win);
          win.onEditCommand((operation) => {
            const active = windowHistories.get(ref)?.history;
            if (!active) return;
            if (operation === "undo" && active.canUndo()) active.undo();
            else if (operation === "redo" && active.canRedo()) active.redo();
          });
        }
        const push = () => {
          if (windowHistories.get(ref)?.history !== history) return;
          const ops: Array<"undo" | "redo"> = [];
          if (history.canUndo()) ops.push("undo");
          if (history.canRedo()) ops.push("redo");
          win.editOperations(ops);
          void call("windows", "setHistory", [ref, snapshotHistory(history)]).catch(
            () => undefined,
          );
        };
        const unsub = history.subscribe ? history.subscribe(push) : () => {};
        windowHistories.set(ref, { history, unsub });
        push();
      },
      setWindowRevert: (win, revert) => {
        const ref = windowRefOf(win);
        if (ref === null) return;
        if (!revert) {
          windowReverts.delete(ref);
          void call("windows", "setRevert", [ref, false, false]).catch(() => undefined);
          return;
        }
        windowReverts.set(ref, revert);
        const enabled = revert.enabled ? revert.enabled() : true;
        void call("windows", "setRevert", [ref, true, enabled]).catch(() => undefined);
      },
    }),
  );

  // ── Document config, chrome state & dialog transport ──────────────────
  let nextDocCallbackId = 0;
  const docOpenHandlers = new Map<number, (path: string) => unknown>();
  const docOpenByFn = new WeakMap<(path: string) => unknown, number>();
  type SaveDocument = NonNullable<DocumentCfg["save"]>;
  const docSaveHandlers = new Map<
    number,
    Pick<DocumentCfg, "save" | "stopSharing" | "isSharing">
  >();
  const docSaveByFn = new WeakMap<SaveDocument, number>();
  type BeforeClose = NonNullable<DocumentCfg["beforeClose"]>;
  const docBeforeCloseHandlers = new Map<number, BeforeClose>();
  const docBeforeCloseByFn = new WeakMap<BeforeClose, number>();
  const docExportBuildHandlers = new Map<
    number,
    (win: Window, format: string) => Promise<unknown>
  >();
  const docExportBuildByFn = new WeakMap<
    (win: Window, format: string) => Promise<unknown>,
    number
  >();
  const docTemplateBodyHandlers = new Map<number, () => unknown>();
  const docTemplateBodyByFn = new WeakMap<() => unknown, number>();
  const docSourceListHandlers = new Map<number, () => Promise<readonly unknown[]>>();
  const docSourceListBySource = new WeakMap<object, number>();
  const docHelpHandlers = new Map<number, () => void>();
  const docHelpByFn = new WeakMap<() => void, number>();
  const docHistoryHosts = new Map<WindowRef, () => void>();
  const serializeDocumentCfg = (cfg: DocumentCfg): WorkerDocumentCfg => {
    let openId = docOpenByFn.get(cfg.open);
    if (openId === undefined) {
      openId = ++nextDocCallbackId;
      docOpenByFn.set(cfg.open, openId);
      docOpenHandlers.set(openId, (path) => cfg.open(path));
    }
    let saveId: number | undefined;
    // The last save ends the sharing too: one without the other is asked for
    // the same way.
    const saving = cfg.save ?? cfg.stopSharing;
    if (saving) {
      saveId = docSaveByFn.get(saving);
      if (saveId === undefined) {
        saveId = ++nextDocCallbackId;
        docSaveByFn.set(saving, saveId);
        docSaveHandlers.set(saveId, cfg);
      }
    }
    let beforeCloseId: number | undefined;
    if (cfg.beforeClose) {
      beforeCloseId = docBeforeCloseByFn.get(cfg.beforeClose);
      if (beforeCloseId === undefined) {
        beforeCloseId = ++nextDocCallbackId;
        docBeforeCloseByFn.set(cfg.beforeClose, beforeCloseId);
        docBeforeCloseHandlers.set(beforeCloseId, cfg.beforeClose);
      }
    }
    let exporter: WorkerDocumentCfg["exporter"];
    if (cfg.exporter) {
      if (typeof cfg.exporter.formats === "function") {
        throw new Error(
          `Dynamic document exporter format lists are not supported in an app worker yet (${cfg.app})`,
        );
      }
      let buildId = docExportBuildByFn.get(cfg.exporter.build);
      if (buildId === undefined) {
        buildId = ++nextDocCallbackId;
        docExportBuildByFn.set(cfg.exporter.build, buildId);
        docExportBuildHandlers.set(buildId, cfg.exporter.build);
      }
      exporter = {
        formats: [...cfg.exporter.formats],
        buildId,
        ...(cfg.exporter.recovery ? { recovery: cfg.exporter.recovery } : {}),
      };
    }
    const templates = cfg.templates?.map((template) => {
      let draftBodyId: number | undefined;
      if (template.draftBody) {
        draftBodyId = docTemplateBodyByFn.get(template.draftBody);
        if (draftBodyId === undefined) {
          draftBodyId = ++nextDocCallbackId;
          docTemplateBodyByFn.set(template.draftBody, draftBodyId);
          docTemplateBodyHandlers.set(draftBodyId, template.draftBody);
        }
      }
      return {
        id: template.id,
        title: template.title,
        ...(template.description !== undefined ? { description: template.description } : {}),
        icon: template.icon,
        ...(draftBodyId !== undefined ? { draftBodyId } : {}),
      };
    });
    const sources = cfg.sources?.map((source) => {
      let listId = docSourceListBySource.get(source);
      if (listId === undefined) {
        listId = ++nextDocCallbackId;
        docSourceListBySource.set(source, listId);
        docSourceListHandlers.set(listId, () => source.list());
      }
      return {
        id: source.id,
        label: source.label,
        listId,
      };
    });
    let helpId: number | undefined;
    if (cfg.help) {
      helpId = docHelpByFn.get(cfg.help);
      if (helpId === undefined) {
        helpId = ++nextDocCallbackId;
        docHelpByFn.set(cfg.help, helpId);
        docHelpHandlers.set(helpId, cfg.help);
      }
    }
    const draftBody =
      cfg.draftBody === undefined
        ? undefined
        : typeof cfg.draftBody === "function"
          ? (cfg.draftBody as () => unknown)()
          : cfg.draftBody;
    return {
      app: cfg.app,
      appLabel: cfg.appLabel,
      ...(cfg.draftsFolder !== undefined ? { draftsFolder: cfg.draftsFolder } : {}),
      ...(cfg.type !== undefined ? { type: cfg.type } : {}),
      ...(cfg.fileIcon !== undefined ? { fileIcon: cfg.fileIcon } : {}),
      ...(cfg.folderIcon !== undefined ? { folderIcon: cfg.folderIcon } : {}),
      ...(cfg.canCreate !== undefined ? { canCreate: cfg.canCreate } : {}),
      ...(cfg.fileAccept !== undefined ? { fileAccept: cfg.fileAccept } : {}),
      ...(cfg.startFolder !== undefined ? { startFolder: cfg.startFolder } : {}),
      ...(draftBody !== undefined ? { draftBody } : {}),
      ...(templates !== undefined ? { templates } : {}),
      ...(sources !== undefined ? { sources } : {}),
      ...(helpId !== undefined ? { helpId } : {}),
      ...(saveId !== undefined ? { saveId } : {}),
      ...(beforeCloseId !== undefined ? { beforeCloseId } : {}),
      ...(exporter !== undefined ? { exporter } : {}),
      openId,
    };
  };
  cleanups.push(
    setDocumentsWorkerTransport({
      chooseDocument: (cfg, opts) => {
        const serialized = serializeDocumentCfg(cfg);
        const parentRef = windowRefOf(opts?.parent);
        return abortable(opts?.signal, false, () =>
          call<boolean>("documents", "choose", [
            serialized,
            {
              ...(parentRef !== null ? { parentRef } : {}),
              ...(opts?.tab ? { tab: opts.tab } : {}),
            },
          ]),
        );
      },
      launchDocumentDialog: (app, cfg, opts) =>
        call<boolean>("documents", "launch", [app, serializeDocumentCfg(cfg), opts ?? {}]),
      markDocumentEdited: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("documents", "markEdited", [ref]).catch(() => undefined);
      },
      documentSaved: (win) => {
        const ref = windowRefOf(win);
        if (ref !== null) void call("documents", "saved", [ref]).catch(() => undefined);
      },
      changesSaved: (win, areSaved) => {
        const ref = windowRefOf(win);
        if (ref !== null)
          void call("documents", "changesSaved", [ref, areSaved]).catch(() => undefined);
      },
      lastSaveOver: (win, name, outcome) => {
        const ref = windowRefOf(win);
        void call("documents", "lastSaveOver", [ref, name, outcome]).catch(() => undefined);
      },
      documentSaveFailed: (win, error) => {
        const ref = windowRefOf(win);
        if (ref === null) return;
        const payload =
          error instanceof Error
            ? {
                message: error.message,
                ...("code" in error && typeof error.code === "string" ? { code: error.code } : {}),
              }
            : { message: String(error) };
        void call("documents", "saveFailed", [ref, payload]).catch(() => undefined);
      },
      noteDocumentParticipants: (win, people) => {
        const ref = windowRefOf(win);
        if (ref !== null)
          void call("documents", "noteParticipants", [ref, [...people]]).catch(() => undefined);
      },
      markRestoredEdited: (cfg, id, add) =>
        callVoid("documents", "markRestoredEdited", [cfg, id, add]),
      nameDocumentVersion: (win, vid, current) => {
        const ref = windowRefOf(win);
        if (ref === null) return Promise.resolve();
        return callVoid("documents", "nameVersion", [ref, vid ?? null, current ?? null]);
      },
      restoreDocumentVersion: (win, vid, ts, name) => {
        const ref = windowRefOf(win);
        if (ref === null) return Promise.resolve();
        return callVoid("documents", "restoreVersion", [ref, vid, ts, name ?? null]);
      },
      setDocumentHistoryHost: (win, show) => {
        const ref = windowRefOf(win);
        if (ref === null) return;
        if (show) docHistoryHosts.set(ref, show);
        else docHistoryHosts.delete(ref);
        void call("documents", "setHistoryHost", [ref, Boolean(show)]).catch(() => undefined);
      },
    }),
  );

  // ── Canvas painter worker proxy ───────────────────────────────────────
  let nextPainterHostId = 0;
  let nextPainterSurfaceId = 0;
  const painterHosts = new Map<
    number,
    {
      readonly messages: Set<(data: JsonValue) => void>;
      readonly errors: Set<(message: string) => void>;
      readonly surfaces: Map<number, DrawingSurfaceEvents>;
    }
  >();
  if (environment.hasPainterWorkers) {
    providePainterWorkers((url): PainterWorkerHost => {
      const hostId = ++nextPainterHostId;
      const messages = new Set<(data: JsonValue) => void>();
      const errors = new Set<(message: string) => void>();
      const surfaces = new Map<number, DrawingSurfaceEvents>();
      painterHosts.set(hostId, { messages, errors, surfaces });
      let dead = false;
      const fail = (message: string) => {
        for (const fn of errors) fn(message);
        if (!errors.size) console.warn("[painter-worker]", message);
      };
      void call("painterWorker", "spawn", [hostId, String(url)]).catch((error: unknown) => {
        dead = true;
        fail(error instanceof Error ? error.message : String(error));
      });
      const thread: DrawingThread = {
        attach(transfer, size, appearance, events, options) {
          const info = remoteDrawingTargetOf(transfer);
          if (!info) throw new Error("Canvas: drawing target did not originate from RemoteRoot");
          const surfaceId = ++nextPainterSurfaceId;
          surfaces.set(surfaceId, events);
          if (!dead) {
            void call("painterWorker", "attach", [
              hostId,
              surfaceId,
              info.window,
              info.id,
              info.width,
              info.height,
              size,
              appearance,
              options ?? null,
            ]).catch((error: unknown) => {
              fail(error instanceof Error ? error.message : String(error));
              events.idle();
            });
          }
          return surfaceId;
        },
        resize(surface, size) {
          if (!dead) void call("painterWorker", "resize", [hostId, surface, size]).catch(() => {});
        },
        picture(surface, frame, picture) {
          if (!dead)
            void call("painterWorker", "picture", [hostId, surface, frame, picture]).catch(
              () => {},
            );
        },
        appearance(surface, appearance) {
          if (!dead)
            void call("painterWorker", "appearance", [hostId, surface, appearance]).catch(() => {});
        },
        read(surface) {
          if (dead) return Promise.reject(new Error("Canvas: the drawing thread stopped"));
          return call<PixelsSpec>("painterWorker", "read", [hostId, surface]);
        },
        detach(surface) {
          surfaces.delete(surface);
          if (!dead) void call("painterWorker", "detach", [hostId, surface]).catch(() => {});
        },
        frame(surface, frame) {
          if (dead) surfaces.get(surface)?.idle();
          else void call("painterWorker", "frame", [hostId, surface, frame]).catch(() => {});
        },
      };
      return {
        thread,
        post(data) {
          if (!dead) void call("painterWorker", "post", [hostId, data]).catch(() => {});
        },
        onMessage(fn) {
          messages.add(fn);
          return () => messages.delete(fn);
        },
        onError(fn) {
          errors.add(fn);
          return () => errors.delete(fn);
        },
        terminate() {
          if (dead) return;
          dead = true;
          surfaces.clear();
          painterHosts.delete(hostId);
          void call("painterWorker", "terminate", [hostId]).catch(() => {});
        },
      };
    });
    cleanups.push(() => {
      providePainterWorkers(null);
    });
  }

  // ── 3D Mesh host proxy ────────────────────────────────────────────────
  let nextMeshId = 0;
  const meshFailHandlers = new Map<number, (message: string) => void>();
  if (environment.hasMeshHost) {
    cleanups.push(
      bindMeshHost((transfer, scene, width, height, dpr, _committed, failed, retire) => {
        const info = remoteCanvasTransferOf(transfer);
        if (!info) throw new Error("MeshView: canvas transfer did not originate from RemoteRoot");
        const meshId = ++nextMeshId;
        meshFailHandlers.set(meshId, failed);
        let disposed = false;
        void call("mesh", "create", [
          meshId,
          info.window,
          info.id,
          info.width,
          info.height,
          info.context,
          scene,
          width,
          height,
          dpr,
        ]).catch((error: unknown) => {
          if (!disposed) failed(error instanceof Error ? error.message : String(error));
        });
        return {
          update(nextScene) {
            if (!disposed) void call("mesh", "update", [meshId, nextScene]).catch(() => {});
          },
          resize(nextW, nextH, nextDpr) {
            if (!disposed)
              void call("mesh", "resize", [meshId, nextW, nextH, nextDpr]).catch(() => {});
          },
          frameDue() {
            if (!disposed) void call("mesh", "frameDue", [meshId]).catch(() => {});
          },
          run(running) {
            if (!disposed) void call("mesh", "run", [meshId, running]).catch(() => {});
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            meshFailHandlers.delete(meshId);
            const done = callVoid("mesh", "dispose", [meshId]).catch(() => undefined);
            retire(done);
            return done;
          },
        };
      }),
    );
  }

  // ── PDF engine proxy (hostServices.sessions.pdf) ──────────────────────
  let nextPdfReqId = 0;
  const pdfPasswordHandlers = new Map<number, (retry: boolean) => Promise<string | null>>();
  const proxyPdfEngine: PdfEngine | null = environment.hasPdfEngine
    ? {
        async open(bytes, openOpts): Promise<PdfDocument> {
          const requestId = ++nextPdfReqId;
          pdfPasswordHandlers.set(requestId, (retry) => openOpts.password(retry));
          try {
            const res = await call<
              | {
                  readonly ok: true;
                  readonly id: PdfDocumentId;
                  readonly pageSizes: readonly PdfPageSize[];
                }
              | {
                  readonly ok: false;
                  readonly reason: "password" | "invalid";
                  readonly message: string;
                }
            >("pdf", "open", [requestId, bytes]);
            if (!res.ok) throw new PdfOpenError(res.reason, res.message);
            const docId = res.id;
            return {
              id: docId,
              pageSizes: res.pageSizes,
              outline: () => call<readonly PdfOutlineEntry[]>("pdf", "outline", [docId]),
              pageText: (page) => call<string>("pdf", "pageText", [docId, page]),
              close: () => {
                void call("pdf", "close", [docId]).catch(() => undefined);
              },
            };
          } finally {
            pdfPasswordHandlers.delete(requestId);
          }
        },
        rasterize: (docId, page, scale) =>
          call<CanvasPixels>("pdf", "rasterize", [docId, page, scale]),
        textRuns: (docId, page) => call<readonly PdfTextRun[]>("pdf", "textRuns", [docId, page]),
      }
    : null;

  // ── Tray transport ────────────────────────────────────────────────────
  const trayIds = new Set<string>();
  const trayHandlers = new Map<
    string,
    {
      click?: (e: TrayClickSample) => void;
      contextMenu?: (e: TrayContextSample) => void;
    }
  >();
  const serializeTraySpec = (spec: {
    id?: string;
    label?: string;
    icon?: string | null;
    color?: Color;
    attention?: boolean;
    playing?: boolean;
    equalizer?: readonly number[];
  }): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (spec.id !== undefined) out.id = spec.id;
    if (spec.label !== undefined) out.label = spec.label;
    if (spec.icon !== undefined) out.icon = spec.icon;
    if (spec.color !== undefined) out.color = spec.color.toString();
    if (spec.attention !== undefined) out.attention = spec.attention;
    if (spec.playing !== undefined) out.playing = spec.playing;
    if (spec.equalizer !== undefined) out.equalizer = [...spec.equalizer];
    return out;
  };
  cleanups.push(
    setTrayWorkerTransport({
      add: (id, spec) => {
        trayIds.add(id);
        void call("tray", "add", [id, serializeTraySpec(spec)]).catch(() => undefined);
      },
      has: (id) => trayIds.has(id),
      count: () => trayIds.size,
      update: (id, patch) => {
        void call("tray", "update", [id, serializeTraySpec(patch)]).catch(() => undefined);
      },
      flashActivity: (id) => {
        void call("tray", "flashActivity", [id]).catch(() => undefined);
      },
      remove: (id) => {
        trayIds.delete(id);
        trayHandlers.delete(id);
        void call("tray", "remove", [id]).catch(() => undefined);
      },
      setPixels: (id, width, height, rgba) => {
        void call("tray", "setPixels", [id, width, height, rgba]).catch(() => undefined);
      },
      onClick: (id, handler) => {
        const entry = trayHandlers.get(id) ?? {};
        if (handler) entry.click = handler;
        else delete entry.click;
        if (entry.click || entry.contextMenu) trayHandlers.set(id, entry);
        else trayHandlers.delete(id);
        void call("tray", "setClickHandler", [id, Boolean(handler)]).catch(() => undefined);
      },
      onContextMenu: (id, handler) => {
        const entry = trayHandlers.get(id) ?? {};
        if (handler) entry.contextMenu = handler;
        else delete entry.contextMenu;
        if (entry.click || entry.contextMenu) trayHandlers.set(id, entry);
        else trayHandlers.delete(id);
        void call("tray", "setContextHandler", [id, Boolean(handler)]).catch(() => undefined);
      },
    }),
  );

  // ── Identity transport ────────────────────────────────────────────────
  let cachedIdentity: PublicIdentity | null = environment.identity
    ? { ...environment.identity }
    : null;
  cleanups.push(
    setIdentityWorkerTransport({
      publicIdentity: async () => {
        const id = await call<PublicIdentity>("identity", "me", []);
        cachedIdentity = { ...id };
        return id;
      },
      currentIdentity: () => (cachedIdentity ? { ...cachedIdentity } : null),
      setScreenName: async (name) => {
        await callVoid("identity", "setScreenName", [name]);
        if (cachedIdentity) cachedIdentity = { ...cachedIdentity, screenName: name };
      },
      setProfile: async (text) => {
        await callVoid("identity", "setProfile", [text]);
        if (cachedIdentity) cachedIdentity = { ...cachedIdentity, profile: text };
      },
      setCard: async (card) => {
        await callVoid("identity", "setCard", [card]);
        if (cachedIdentity) cachedIdentity = { ...cachedIdentity, card };
      },
      sign: (message) => call<string>("identity", "sign", [message]),
      signSystem: (signer, tag, fields) =>
        call<string>("identity", "signSystem", [signer, tag, fields]),
    }),
  );

  // ── CodeEditor collaboration mirror (Yjs worker ↔ main sync) ──────────
  const COLLAB_MIRROR_ORIGIN = Symbol("code-editor-collab-mirror");
  interface WorkerCollabMirror {
    readonly applyRemoteUpdate: (update: Uint8Array) => void;
    readonly applyMainAwareness: (cursor: unknown, yoreSelections: unknown) => void;
    readonly dispose: () => void;
  }
  const activeCodeCollabs = new Map<string, WorkerCollabMirror>();
  cleanups.push(
    setCodeEditorCollaborationWorkerTransport({
      async create(opts) {
        const { text, awareness } = opts;
        const ydoc = text.doc;
        if (!ydoc) throw new Error("Collaborative text has no document");
        const { Y, awarenessProtocol } = await import("../../../../../vendor/yjs/yjs.mjs");
        let textName = "content";
        for (const [key, shared] of ydoc.share.entries()) {
          if ((shared as unknown) === text) {
            textName = key;
            break;
          }
        }
        const initialUpdate = Y.encodeStateAsUpdate(ydoc);
        const remoteClientIds = [...awareness.getStates().keys()].filter(
          (clientId) => clientId !== awareness.clientID,
        );
        const initialRemoteAwareness =
          remoteClientIds.length > 0
            ? awarenessProtocol.encodeAwarenessUpdate(awareness, remoteClientIds)
            : null;
        const id = await call<CodeEditorCollaborationId>("codeEditorCollab", "create", [
          textName,
          initialUpdate,
          initialRemoteAwareness,
        ]);
        let disposed = false;
        const onDocUpdate = (update: Uint8Array, origin: unknown) => {
          if (disposed || origin === COLLAB_MIRROR_ORIGIN) return;
          void call("codeEditorCollab", "update", [id, update]).catch(() => undefined);
        };
        const onAwarenessUpdate = (
          changes: { added: number[]; updated: number[]; removed: number[] },
          origin: unknown,
        ) => {
          if (disposed || origin === COLLAB_MIRROR_ORIGIN) return;
          const remoteChanged = changes.added
            .concat(changes.updated, changes.removed)
            .filter((clientId) => clientId !== awareness.clientID);
          if (remoteChanged.length === 0) return;
          const encoded = awarenessProtocol.encodeAwarenessUpdate(awareness, remoteChanged);
          void call("codeEditorCollab", "awareness", [id, encoded]).catch(() => undefined);
        };
        ydoc.on("update", onDocUpdate);
        awareness.on("update", onAwarenessUpdate);
        const mirror: WorkerCollabMirror = {
          applyRemoteUpdate(update) {
            if (disposed) return;
            Y.applyUpdate(ydoc, update, COLLAB_MIRROR_ORIGIN);
          },
          applyMainAwareness(cursor, yoreSelections) {
            if (disposed) return;
            const current: unknown = awareness.getLocalState();
            const base =
              current && typeof current === "object" && !Array.isArray(current)
                ? (current as Record<string, unknown>)
                : {};
            awareness.setLocalState({ ...base, cursor, yoreSelections });
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            activeCodeCollabs.delete(id);
            ydoc.off("update", onDocUpdate);
            awareness.off("update", onAwarenessUpdate);
            void call("codeEditorCollab", "dispose", [id]).catch(() => undefined);
          },
        };
        activeCodeCollabs.set(id, mirror);
        return {
          id,
          dispose() {
            mirror.dispose();
          },
        };
      },
    }),
  );

  // ── Mail transport ────────────────────────────────────────────────────
  let cachedMailPeers: MailPeer[] = environment.mailPeers ? [...environment.mailPeers] : [];
  cleanups.push(
    setMailWorkerTransport({
      list: (folder, reader) => call<MailItem[]>("mail", "list", [folder, reader]),
      read: (id, reader) => call<MailItem | null>("mail", "read", [id, reader]),
      proofFor: (id, reader) => call<SignedProof | null>("mail", "proofFor", [id, reader]),
      markRead: (id) => callVoid("mail", "markRead", [id]),
      moveToTrash: (id) => callVoid("mail", "moveToTrash", [id]),
      remove: (id) => callVoid("mail", "remove", [id]),
      saveDraft: (draft, id) => call<string>("mail", "saveDraft", [draft, id ?? null]),
      send: (letter, opts) =>
        call<SentMail>("mail", "send", [letter, opts?.draftId ? { draftId: opts.draftId } : {}]),
      connect: () => callVoid("mail", "connect", []),
      peers: () => cachedMailPeers.map((p) => ({ ...p })),
      addPeer: (pubkey, screenName = "") => {
        const known = cachedMailPeers.find((p) => p.pubkey === pubkey);
        if (known) return { ...known };
        const entry: MailPeer = { pubkey, screenName, lastSeen: 0 };
        cachedMailPeers = [...cachedMailPeers, entry];
        void call("mail", "addPeer", [pubkey, screenName]).catch(() => undefined);
        return { ...entry };
      },
    }),
  );

  // ── MailPreview transport ─────────────────────────────────────────────
  cleanups.push(
    setMailPreviewWorkerTransport({
      register: (kind) => {
        void call("mailPreviews", "register", [kind]).catch(() => undefined);
      },
      ensureOwner: (kind) => callVoid("mailPreviews", "ensureOwner", [kind]),
      mount: async (host, kind, envelope) => {
        const slot = new Box();
        host.replaceChildren([slot]);
        const target = windowRefForNode(host);
        if (!target) return null;
        target.flush();
        const res = await call<{ readonly mounted: boolean; readonly previewId?: number }>(
          "mailPreviews",
          "mount",
          [target.ref, slot.id, kind, envelope],
        );
        if (!res.mounted || res.previewId === undefined) {
          if (slot.parent === host) host.remove(slot);
          slot.dispose();
          return null;
        }
        const previewId = res.previewId;
        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          void call("mailPreviews", "unmount", [previewId]).catch(() => undefined);
          if (slot.parent === host) host.remove(slot);
          slot.dispose();
        };
      },
    }),
  );

  // ── Rooms transport ───────────────────────────────────────────────────
  let nextRoomId = 0;
  interface WorkerRoomState {
    readonly peerId: string;
    readonly peers: Set<string>;
    readonly joinHandlers: Set<(peerId: string) => void>;
    readonly leaveHandlers: Set<(peerId: string) => void>;
    readonly channels: Map<string, Set<(data: unknown, peerId: unknown, meta: unknown) => void>>;
    readonly proofs: Map<string, WorkerPeerStanding>;
    readonly proofHandlers: Set<(peerId: string) => void>;
  }
  const activeRooms = new Map<number, WorkerRoomState>();
  cleanups.push(
    setRoomsWorkerTransport({
      async join(name, opts) {
        const roomId = ++nextRoomId;
        const joined = await call<{ readonly peerId: string; readonly peers: readonly string[] }>(
          "rooms",
          "join",
          [roomId, name, opts],
        );
        const state: WorkerRoomState = {
          peerId: joined.peerId,
          peers: new Set(joined.peers),
          joinHandlers: new Set(),
          leaveHandlers: new Set(),
          channels: new Map(),
          proofs: new Map(),
          proofHandlers: new Set(),
        };
        activeRooms.set(roomId, state);
        return {
          peerId: joined.peerId,
          native: {
            makeAction(channelName, binary = false) {
              let handlers = state.channels.get(channelName);
              if (!handlers) {
                handlers = new Set();
                state.channels.set(channelName, handlers);
                void call("rooms", "openChannel", [roomId, channelName, binary]).catch(
                  () => undefined,
                );
              }
              const send = (data: unknown, target?: unknown, meta?: unknown) => {
                const to =
                  target === undefined
                    ? null
                    : target === SELF
                      ? joined.peerId
                      : typeof target === "string"
                        ? target
                        : null;
                return call("rooms", "send", [
                  roomId,
                  channelName,
                  binary,
                  data,
                  to,
                  meta ?? null,
                ]).catch(() => undefined);
              };
              const receive = (
                handler: (data: unknown, peerId: unknown, meta: unknown) => void,
              ) => {
                handlers.add(handler);
              };
              return [send, receive];
            },
            onPeerJoin(fn) {
              state.joinHandlers.add(fn);
              for (const peerId of state.peers) fn(peerId);
            },
            onPeerLeave(fn) {
              state.leaveHandlers.add(fn);
            },
            getPeers() {
              const out: Record<string, true> = {};
              for (const peerId of state.peers) out[peerId] = true;
              return out;
            },
            prove() {
              const prove = (peerId?: string, key?: string) => {
                void call("rooms", "prove", [roomId, peerId ?? null, key ?? null]).catch(
                  (error: unknown) => {
                    console.warn("[rooms] no proofs in this room:", error);
                  },
                );
              };
              prove();
              return {
                keyOf: (peerId) => state.proofs.get(peerId)?.key ?? null,
                standing: (peerId) => state.proofs.get(peerId)?.standing ?? "waiting",
                linkOf: (peerId) => state.proofs.get(peerId)?.link ?? null,
                ask(peerId, key) {
                  const known = state.proofs.get(peerId);
                  if (!known || known.standing !== "proven" || (key && known.key !== key))
                    prove(peerId, key);
                },
                onChange(fn) {
                  state.proofHandlers.add(fn);
                  return () => state.proofHandlers.delete(fn);
                },
                stop: () => {
                  state.proofHandlers.clear();
                },
              };
            },
            leave() {
              activeRooms.delete(roomId);
              state.joinHandlers.clear();
              state.leaveHandlers.clear();
              state.channels.clear();
              state.proofs.clear();
              state.proofHandlers.clear();
              void call("rooms", "leave", [roomId]).catch(() => undefined);
            },
          },
        };
      },
    }),
  );

  return {
    pdfEngine: proxyPdfEngine,
    serializeDocumentCfg,
    handleSpeechEvent(handle, event, error) {
      const cb = speechCallbacks.get(handle);
      if (!cb) return;
      speechCallbacks.delete(handle);
      if (event === "ended") cb.onEnded();
      else cb.onError(new Error(error ?? "Speech playback failed"));
    },
    handleNotifyAction(id, label) {
      const cb = notifyActions.get(id);
      notifyActions.delete(id);
      if (!cb) return;
      try {
        cb(label);
      } catch (error) {
        console.warn("[notify] action handler threw:", error);
      }
    },
    handleTrayEvent(id, event, sample) {
      const entry = trayHandlers.get(id);
      if (!entry) return;
      try {
        if (event === "click") entry.click?.(sample as TrayClickSample);
        else entry.contextMenu?.(sample as TrayContextSample);
      } catch (error) {
        console.warn("[tray] handler threw:", error);
      }
    },
    updateIdentity(identity) {
      cachedIdentity = identity ? { ...identity } : null;
    },
    updateMailPeers(peers) {
      cachedMailPeers = peers.map((p) => ({ ...p }));
    },
    handleRoomEvent(roomId, event, peerId) {
      const state = activeRooms.get(roomId);
      if (!state) return;
      if (event === "join") {
        state.peers.add(peerId);
        for (const fn of Array.from(state.joinHandlers)) fn(peerId);
      } else {
        state.peers.delete(peerId);
        state.proofs.delete(peerId);
        for (const fn of Array.from(state.leaveHandlers)) fn(peerId);
      }
    },
    handleRoomProof(roomId, peerId, proof) {
      const state = activeRooms.get(roomId);
      if (!state) return;
      state.proofs.set(peerId, proof);
      for (const fn of Array.from(state.proofHandlers)) fn(peerId);
    },
    handleRoomMessage(roomId, channel, _binary, from, data, meta) {
      const state = activeRooms.get(roomId);
      const handlers = state?.channels.get(channel);
      if (!state || !handlers) return;
      const sender = from === state.peerId ? SELF : from;
      for (const fn of Array.from(handlers)) fn(data, sender, meta);
    },
    handlePainterEvent(event) {
      const host = painterHosts.get(event.hostId);
      if (!host) return;
      if (event.event === "message") {
        for (const fn of host.messages) fn(event.data ?? null);
      } else if (event.event === "error") {
        for (const fn of host.errors) fn(event.message ?? "Painter worker error");
      } else if (event.event === "committed" && event.surfaceId !== undefined) {
        host.surfaces.get(event.surfaceId)?.committed();
      } else if (event.event === "idle" && event.surfaceId !== undefined) {
        host.surfaces.get(event.surfaceId)?.idle(event.timing);
      }
    },
    handleMeshEvent(meshId, _event, message) {
      meshFailHandlers.get(meshId)?.(message);
    },
    handlePdfPassword(requestId, retry) {
      const handler = pdfPasswordHandlers.get(requestId);
      if (!handler) {
        void call("pdf", "passwordReply", [requestId, null]).catch(() => undefined);
        return;
      }
      void handler(retry).then(
        (answer) => {
          void call("pdf", "passwordReply", [requestId, answer]).catch(() => undefined);
        },
        () => {
          void call("pdf", "passwordReply", [requestId, null]).catch(() => undefined);
        },
      );
    },
    handleDocumentOpen(openId, path) {
      const handler = docOpenHandlers.get(openId);
      if (!handler) return;
      void Promise.resolve(handler(path)).catch((error: unknown) => {
        console.error("[app-worker] document open failed:", error);
      });
    },
    async handleDocumentCallback(callback) {
      switch (callback.type) {
        case "save": {
          const cfg = docSaveHandlers.get(callback.callbackId);
          const win = windowByRef(callback.window);
          if (!cfg || !win) return undefined;
          // Judged here, where the app reports a failure: its word to the
          // desktop may still be on its way.
          try {
            await lastSave(win, cfg, {
              // The desktop tells the user of a save that fails now.
              onLeft: () =>
                void call("documents", "sharingEnded", [callback.window]).catch(() => undefined),
            });
          } catch (error) {
            // The desktop tells the user of this rejection. Noted here too, so
            // that the next save that succeeds takes it back there.
            if (!isUnaskedSave(error)) noteFailedSave(win, error);
            throw error;
          }
          return undefined;
        }
        case "before-close": {
          const handler = docBeforeCloseHandlers.get(callback.callbackId);
          const win = windowByRef(callback.window);
          if (handler && win) await handler(win, { discards: callback.discards });
          return undefined;
        }
        case "export-build": {
          const handler = docExportBuildHandlers.get(callback.callbackId);
          const win = windowByRef(callback.window);
          if (!handler || !win) return null;
          return handler(win, callback.format);
        }
        case "history-action": {
          const entry = windowHistories.get(callback.window);
          if (!entry) return undefined;
          const { history } = entry;
          if (callback.action === "undo") history.undo();
          else if (callback.action === "redo") history.redo();
          else if (callback.action === "jumpTo" && callback.position !== undefined)
            history.jumpTo?.(callback.position);
          else if (callback.action === "record") history.record?.(callback.label);
          void call("windows", "setHistory", [callback.window, snapshotHistory(history)]).catch(
            () => undefined,
          );
          return undefined;
        }
        case "revert-action": {
          const revert = windowReverts.get(callback.window);
          if (!revert) return callback.action === "enabled" ? false : undefined;
          if (callback.action === "enabled") return revert.enabled ? revert.enabled() : true;
          if (callback.action === "flush") {
            await revert.flush?.();
            return undefined;
          }
          await revert.apply?.();
          return undefined;
        }
        case "history-host-show": {
          docHistoryHosts.get(callback.window)?.();
          return undefined;
        }
        case "template-draft-body": {
          const handler = docTemplateBodyHandlers.get(callback.callbackId);
          return handler ? await handler() : undefined;
        }
        case "source-list": {
          const handler = docSourceListHandlers.get(callback.callbackId);
          return handler ? [...(await handler())] : [];
        }
        case "document-help": {
          docHelpHandlers.get(callback.callbackId)?.();
          return undefined;
        }
        case "document-open": {
          const handler = docOpenHandlers.get(callback.openId);
          if (handler) await handler(callback.path);
          return undefined;
        }
      }
    },
    handleCodeEditorCollabUpdate(id, update) {
      activeCodeCollabs.get(id)?.applyRemoteUpdate(update);
    },
    handleCodeEditorCollabAwareness(id, cursor, yoreSelections) {
      activeCodeCollabs.get(id)?.applyMainAwareness(cursor, yoreSelections);
    },
    updateScreensaverState(next) {
      screensaverState = {
        timeoutSec: next.config.timeoutSec,
        enabled: { ...next.config.enabled },
        locks: next.config.locks,
        active: next.active,
      };
    },
    updateVnetState(next) {
      applyVnetState(next);
    },
    updateVnetStatus(status) {
      if (status !== undefined) vnetStatus = status;
    },
    updateYorenetRelayCount(count) {
      yorenetRelayCount = count;
    },
    updateRemoteDesktopState(next) {
      const prevAvail = remoteDesktopState.availability;
      remoteDesktopState = {
        availability: next.availability,
        remoteControlActive: next.remoteControlActive,
        sessions: [...next.sessions],
      };
      if (prevAvail !== next.availability) {
        for (const listener of Array.from(remoteAvailabilityListeners)) {
          try {
            listener();
          } catch (error) {
            console.warn("[remote-desktop] availability listener threw:", error);
          }
        }
      }
    },
    handleWebRequestLog(snapshot, entry, notify) {
      webLogState = {
        log: [...snapshot.log],
        stats: { ...snapshot.stats },
      };
      if (!notify) return;
      for (const fn of Array.from(webLogListeners)) {
        try {
          fn(entry);
        } catch (error) {
          console.warn("[net-web/request-log] subscriber threw:", error);
        }
      }
    },
    syncTypographyFromStorage,
    release() {
      speechCallbacks.clear();
      notifyActions.clear();
      trayIds.clear();
      trayHandlers.clear();
      activeRooms.clear();
      painterHosts.clear();
      meshFailHandlers.clear();
      pdfPasswordHandlers.clear();
      docOpenHandlers.clear();
      docSaveHandlers.clear();
      docBeforeCloseHandlers.clear();
      docExportBuildHandlers.clear();
      docTemplateBodyHandlers.clear();
      docSourceListHandlers.clear();
      docHelpHandlers.clear();
      docHistoryHosts.clear();
      for (const entry of windowHistories.values()) entry.unsub();
      windowHistories.clear();
      windowReverts.clear();
      for (const collab of Array.from(activeCodeCollabs.values())) collab.dispose();
      activeCodeCollabs.clear();
      remoteAvailabilityListeners.clear();
      webLogListeners.clear();
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}
