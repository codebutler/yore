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
  WorkerRemoteDesktopState,
  WorkerScreensaverState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
} from "../../../../gui/internal/app-worker-protocol.ts";
import type { Window } from "../../../../gui/internal/widgets/window.ts";
import { bindStoragePersistence } from "../../../storage.ts";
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
  handleSpeechEvent(handle: number, event: "ended" | "error", error?: string): void;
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

  return {
    handleSpeechEvent(handle, event, error) {
      const cb = speechCallbacks.get(handle);
      if (!cb) return;
      speechCallbacks.delete(handle);
      if (event === "ended") cb.onEnded();
      else cb.onError(new Error(error ?? "Speech playback failed"));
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
      remoteAvailabilityListeners.clear();
      webLogListeners.clear();
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}
