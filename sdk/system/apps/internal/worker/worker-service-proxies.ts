// Worker-side host-service proxies installed inside an isolated app worker
// realm (#2703). Binds PageHost, ClipboardHost, StoragePersistence,
// SpeechAudio, WindowEffects, Typography, and the Dialog / Notify /
// Permissions / Screensaver / Packages / Sync / Vnet / AppleTalk / SMB /
// YoreNet / Nostr / Neighbors / Sharing / ShellServer / RemoteDesktop /
// WebStorage / WebRequestLog worker transports over the worker's RPC channel.

import { promiseFrom } from "../../../../std/promise.ts";
import { bindClipboardHost, type ClipboardData } from "../../../../platform/clipboard.ts";
import { bindPageHost } from "../../../../platform/lifecycle.ts";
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
  WorkerDocumentCfg,
  WorkerRemoteDesktopState,
  WorkerScreensaverState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
} from "../../../../gui/internal/app-worker-protocol.ts";
import type { Window } from "../../../../gui/internal/widgets/window.ts";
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
import { setDocumentsWorkerTransport } from "../../../documents/internal/transport.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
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
import { setSyncWorkerTransport } from "../../../sync/internal/transport.ts";
import { setTypographyWorkerTransport } from "../../../typography/internal/transport.ts";
import { setVnetWorkerTransport } from "../../../vnet/internal/transport.ts";
import { DEFAULT_CONFIG, type VnetConfig } from "../../../vnet/internal/config.ts";
import { setAppleTalkWorkerTransport } from "../../../appletalk/internal/transport.ts";
import { setSmbWorkerTransport } from "../../../smb/internal/transport.ts";
import { setYoreNetWorkerTransport } from "../../../yorenet/internal/transport.ts";
import { setNostrWorkerTransport } from "../../../nostr/internal/transport.ts";
import { setNeighborsWorkerTransport } from "../../../neighbors/internal/transport.ts";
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
  readonly unavailable: (what: string) => Error;
}): WorkerServiceProxyController {
  const { environment, call, windowRefOf, unavailable } = options;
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
      writeData: (data) => call<boolean>("clipboard", "writeData", [data]),
    }),
  );

  // ── StoragePersistence ────────────────────────────────────────────────
  cleanups.push(
    bindStoragePersistence({
      persisted: () => call<boolean | null>("storage", "persisted", []),
      persist: () => call<boolean | null>("storage", "persist", []),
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
  cleanups.push(
    setNotifyWorkerTransport({
      show(text, opts) {
        const id = ++nextNotifyId;
        void call("notify", "show", [id, text, opts]).catch(() => undefined);
        return {
          dismiss: () => {
            void call("notify", "dismiss", [id]).catch(() => undefined);
          },
        };
      },
      progress(text, opts) {
        const id = ++nextNotifyId;
        void call("notify", "progress", [id, text, opts]).catch(() => undefined);
        return {
          update: (progress) => {
            void call("notify", "progressUpdate", [id, progress]).catch(() => undefined);
          },
          done: (finalText) => {
            void call("notify", "progressDone", [id, finalText ?? null]).catch(() => undefined);
          },
          dismiss: () => {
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
    active: boolean;
  } = {
    timeoutSec: environment.screensaver.config.timeoutSec,
    enabled: { ...environment.screensaver.config.enabled },
    active: environment.screensaver.active,
  };
  cleanups.push(
    setScreensaverWorkerTransport({
      getConfig: (): SaverConfig => ({
        timeoutSec: screensaverState.timeoutSec,
        enabled: { ...screensaverState.enabled },
      }),
      setConfig: (partial) => {
        if (partial.timeoutSec !== undefined) screensaverState.timeoutSec = partial.timeoutSec;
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
    }),
  );

  // ── Packages transport ────────────────────────────────────────────────
  cleanups.push(
    setPackagesWorkerTransport({
      packages: () => call<PackageInfo[]>("packages", "list", []),
      install: (id) => call<boolean>("packages", "install", [id]),
      remove: (id) => call<boolean>("packages", "remove", [id]),
      ensureDisc: (id) => call<string>("packages", "ensureDisc", [id]),
      ensurePackage: (id) => call<string | null>("packages", "ensurePackage", [id]),
      ensureApp: (appId) => call<{ [id: string]: string }>("packages", "ensureApp", [appId]),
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
      setShareOfflineRelay: (id, enabled) =>
        callVoid("sync", "setShareOfflineRelay", [id, enabled]),
      devices: () => call<SyncDevice[]>("sync", "devices", []),
      joinFromDevice: (deviceId, roomId, opts) =>
        call<SyncShare>("sync", "joinFromDevice", [
          deviceId,
          roomId,
          opts?.localRoot ? { localRoot: opts.localRoot } : {},
        ]),
      pathState: () => "idle",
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
    }),
  );
  cleanups.push(
    setSmbWorkerTransport({
      confirmSmbWritesStop: (action) => call<boolean>("smb", "confirmWritesStop", [action]),
    }),
  );

  // ── YoreNet fabric transport ──────────────────────────────────────────
  let yorenetRelayCount = environment.yorenetRelayCount;
  cleanups.push(
    setYoreNetWorkerTransport({
      ensureOnline: () => callVoid("yorenet", "ensureOnline", []),
      disconnect: () => callVoid("yorenet", "disconnect", []),
      getRelayCount: () => yorenetRelayCount,
    }),
  );

  // ── Nostr transport ───────────────────────────────────────────────────
  cleanups.push(
    setNostrWorkerTransport({
      account: () => call<NostrAccount>("nostr", "account", []),
    }),
  );

  // ── Neighbors identity / sharing transport ────────────────────────────
  cleanups.push(
    setNeighborsWorkerTransport({
      getIdentity: () => call<NetFsIdentity>("neighbors", "getIdentity", []),
      setHostname: (name) => call<NetFsIdentity>("neighbors", "setHostname", [name]),
      getSharedPaths: () => call<string[]>("neighbors", "getSharedPaths", []),
      setSharedPaths: (paths) => call<string[]>("neighbors", "setSharedPaths", [paths]),
      getSharingEnabled: () => call<boolean>("neighbors", "getSharingEnabled", []),
      setSharingEnabled: (enabled) => call<boolean>("neighbors", "setSharingEnabled", [enabled]),
    }),
  );

  // ── Sharing service transport ─────────────────────────────────────────
  cleanups.push(
    setSharingWorkerTransport({
      computerName: () => call<string>("sharing", "computerName", []),
      setComputerName: (name) => call<"saved" | "empty">("sharing", "setComputerName", [name]),
      setFileSharing: (on) => callVoid("sharing", "setFileSharing", [on]),
      shareFolder: (path) =>
        call<"added" | "reserved" | "duplicate">("sharing", "shareFolder", [path]),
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
      save: (cards) => callVoid("contacts", "save", [cards]),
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

  // ── Window actions transport ──────────────────────────────────────────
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
    }),
  );

  // ── Read-only document config & dialog transport ──────────────────────
  let nextDocOpenId = 0;
  const docOpenHandlers = new Map<number, (path: string) => unknown>();
  const docOpenByFn = new WeakMap<(path: string) => unknown, number>();
  const serializeDocumentCfg = (cfg: DocumentCfg): WorkerDocumentCfg => {
    if (
      cfg.canCreate !== false ||
      cfg.draftBody !== undefined ||
      cfg.exporter !== undefined ||
      cfg.beforeClose !== undefined ||
      cfg.sources !== undefined ||
      cfg.templates !== undefined ||
      cfg.help !== undefined
    ) {
      throw new Error(
        `Writable/custom document windows are not supported in an app worker yet (${cfg.app})`,
      );
    }
    let openId = docOpenByFn.get(cfg.open);
    if (openId === undefined) {
      openId = ++nextDocOpenId;
      docOpenByFn.set(cfg.open, openId);
      docOpenHandlers.set(openId, (path) => cfg.open(path));
    }
    return {
      app: cfg.app,
      appLabel: cfg.appLabel,
      ...(cfg.type !== undefined ? { type: cfg.type } : {}),
      ...(cfg.fileIcon !== undefined ? { fileIcon: cfg.fileIcon } : {}),
      ...(cfg.folderIcon !== undefined ? { folderIcon: cfg.folderIcon } : {}),
      canCreate: false,
      ...(cfg.fileAccept !== undefined ? { fileAccept: cfg.fileAccept } : {}),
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
    updateScreensaverState(next) {
      screensaverState = {
        timeoutSec: next.config.timeoutSec,
        enabled: { ...next.config.enabled },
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
      painterHosts.clear();
      meshFailHandlers.clear();
      pdfPasswordHandlers.clear();
      docOpenHandlers.clear();
      remoteAvailabilityListeners.clear();
      webLogListeners.clear();
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}
