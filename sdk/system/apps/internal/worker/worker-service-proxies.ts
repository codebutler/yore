// Worker-side host-service proxies installed inside an isolated app worker
// realm (#2703). Binds PageHost, ClipboardHost, StoragePersistence,
// SpeechAudio, and the Dialog / Notify / Permissions / Screensaver /
// Packages / Sync worker transports over the worker's RPC channel.

import { bindClipboardHost } from "../../../../platform/clipboard.ts";
import { bindPageHost } from "../../../../platform/lifecycle.ts";
import {
  bindSpeechAudio,
  type SpeechAudio,
  type SpeechPlayback,
} from "../../../../platform/speech.ts";
import type {
  InitEnvironment,
  WindowRef,
  WorkerScreensaverState,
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
import { saverOptedOut } from "../../../environment/internal/boot-flags.ts";
import type { PackageInfo } from "../../../packages.ts";
import type { SyncShare } from "../../../sync.ts";

export type WorkerRpcCall = <T = unknown>(
  service: string,
  method: string,
  args: readonly unknown[],
) => Promise<T>;

export interface WorkerServiceProxyController {
  handleSpeechEvent(handle: number, event: "ended" | "error", error?: string): void;
  updateScreensaverState(state: WorkerScreensaverState): void;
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
      readImage: () => call<Uint8Array | null>("clipboard", "readImage", []),
      writeImage: (png) => call<boolean>("clipboard", "writeImage", [png]),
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
      invite: (id) => call<string>("sync", "invite", [id]),
      leaveShare: (id) => callVoid("sync", "leaveShare", [id]),
      setSharePaused: (id, paused) => callVoid("sync", "setSharePaused", [id, paused]),
      pathState: () => "idle",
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
    release() {
      speechCallbacks.clear();
      for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    },
  };
}
