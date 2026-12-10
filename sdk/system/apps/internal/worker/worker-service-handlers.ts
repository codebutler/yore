// Main-thread RPC handlers for worker-proxied host services (#2703).
// Domain services (dialog, notify, permissions, screensaver, packages, sync)
// are dynamically imported on first use so the worker client's static import
// graph stays lean for standalone single-app hosts.

import {
  clipboardHostBound,
  readClipboardData,
  readClipboardImage,
  readClipboardRich,
  readClipboardText,
  writeClipboardData,
  writeClipboardImage,
  writeClipboardRich,
  writeClipboardText,
  writeClipboardTextOrThrow,
  type ClipboardData,
} from "../../../../platform/clipboard.ts";
import {
  createSpeechAudio,
  type SpeechAudio,
  type SpeechPlayback,
} from "../../../../platform/speech.ts";
import type {
  MainMessage,
  Unsequenced,
  WindowRef,
  WorkerRemoteDesktopState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
} from "../../../../gui/internal/app-worker-protocol.ts";
import type { Window } from "../../../../gui/internal/widgets/window.ts";
import type { MonoFontId } from "../../../../platform/mono-font-options.ts";
import { persisted, requestPersistence } from "../../../storage.ts";
import type { SavedPermission } from "../../../scripting/internal/permissions.ts";
import type { Notification, ProgressNotification, ProgressUpdate } from "../../../notify.ts";

export interface WorkerServiceHandlerContext {
  readonly resolveWindow: (ref: WindowRef) => Window | null;
  readonly post: (message: Unsequenced<MainMessage>) => number;
}

export type WorkerServiceHandler = (...args: unknown[]) => unknown;

export interface WorkerServiceHandlers {
  readonly handlers: Readonly<Record<string, WorkerServiceHandler>>;
  dispose(): void;
}

// Desktop-only service handlers (packages, sync) are registered by the full
// desktop boot composition (`shell/boot-services-full.ts`) so reduced slices
// (`scripts/native/scriptc/slice-session.ts`) never pull in packages/trystero/
// web-worker graphs through `app-worker-client.ts`.
const desktopHandlers = new Map<string, WorkerServiceHandler>();

/** Register main-thread worker service RPC handlers supplied by the full
 *  desktop composition; returns a cleanup that unregisters them. */
export function registerDesktopWorkerServiceHandlers(
  entries: Readonly<Record<string, WorkerServiceHandler>>,
): () => void {
  for (const [name, fn] of Object.entries(entries)) desktopHandlers.set(name, fn);
  return () => {
    for (const [name, fn] of Object.entries(entries)) {
      if (desktopHandlers.get(name) === fn) desktopHandlers.delete(name);
    }
  };
}

/** Look up a dynamically registered desktop worker service handler, if any. */
export function desktopWorkerServiceHandler(name: string): WorkerServiceHandler | undefined {
  return desktopHandlers.get(name);
}

/** Desktop-only live state snapshots and push subscriptions registered by
 *  `shell/boot-services-full.ts` so reduced slices never pull in vnet,
 *  yorenet, remote-desktop, or net-web graphs through `app-worker-client.ts`. */
export interface DesktopWorkerInitState {
  readonly vnet?: WorkerVnetState;
  readonly yorenetRelayCount: number;
  readonly remoteDesktop: WorkerRemoteDesktopState;
  readonly webRequestLog?: WorkerWebRequestLogSnapshot;
}

export interface DesktopWorkerStateEmitter {
  pushVnetState(state: WorkerVnetState): void;
  pushYorenetRelayCount(relayCount: number): void;
  pushRemoteDesktopState(state: WorkerRemoteDesktopState): void;
  pushWebRequestLog(
    snapshot: WorkerWebRequestLogSnapshot,
    entry: WorkerWebRequestLogEntry | null,
    notify: boolean,
  ): void;
}

export interface DesktopWorkerStateSubscription {
  refreshBeforeShow(): void;
  refreshYorenetRelayCount(): void;
  setWebRequestLogSubscribed(active: boolean): void;
  dispose(): void;
}

export interface DesktopWorkerStateBridge {
  readInitState(): DesktopWorkerInitState;
  attachWorker(emitter: DesktopWorkerStateEmitter): DesktopWorkerStateSubscription;
}

let stateBridge: DesktopWorkerStateBridge | null = null;

/** Register the desktop-only worker state bridge; returns a cleanup. */
export function registerDesktopWorkerStateBridge(bridge: DesktopWorkerStateBridge): () => void {
  stateBridge = bridge;
  return () => {
    if (stateBridge === bridge) stateBridge = null;
  };
}

/** Active desktop worker state bridge, or null in reduced slices/tests. */
export function desktopWorkerStateBridge(): DesktopWorkerStateBridge | null {
  return stateBridge;
}

function resolveDialogOpts(
  raw: unknown,
  resolveWindow: (ref: WindowRef) => Window | null,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "parentRef" || key === "ownerRef") continue;
    out[key] = value;
  }
  if (typeof input.parentRef === "number") {
    const parent = resolveWindow(input.parentRef);
    if (parent) out.parent = parent;
  }
  if (typeof input.ownerRef === "number") {
    const owner = resolveWindow(input.ownerRef);
    if (owner) out.owner = owner;
  }
  return out;
}

export function createWorkerServiceHandlers(
  ctx: WorkerServiceHandlerContext,
): WorkerServiceHandlers {
  // Owned speech voices & active playbacks: disposed when the worker exits.
  const voices = new Map<number, SpeechAudio>();
  const playbacks = new Map<number, SpeechPlayback>();
  const getVoice = (voiceId: number): SpeechAudio => {
    let voice = voices.get(voiceId);
    if (!voice) {
      voice = createSpeechAudio();
      voices.set(voiceId, voice);
    }
    return voice;
  };

  // Owned notifications: dismissed when the worker exits.
  const notifications = new Map<number, Notification | ProgressNotification>();

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    // ── Clipboard ───────────────────────────────────────────────────────
    "clipboard.readText": () => (clipboardHostBound() ? readClipboardText() : null),
    "clipboard.readRich": () => (clipboardHostBound() ? readClipboardRich() : null),
    "clipboard.writeText": (text) =>
      clipboardHostBound() ? writeClipboardText(text as string) : false,
    "clipboard.writeTextOrThrow": (text) => writeClipboardTextOrThrow(text as string),
    "clipboard.writeRich": (text, html) =>
      clipboardHostBound() ? writeClipboardRich(text as string, html as string) : false,
    "clipboard.readImage": () => (clipboardHostBound() ? readClipboardImage() : null),
    "clipboard.writeImage": (png) =>
      clipboardHostBound() ? writeClipboardImage(png as Uint8Array) : false,
    "clipboard.readData": () => (clipboardHostBound() ? readClipboardData() : null),
    "clipboard.writeData": (data) =>
      clipboardHostBound() ? writeClipboardData(data as ClipboardData) : false,

    // ── Storage persistence ─────────────────────────────────────────────
    "storage.persisted": () => persisted(),
    "storage.persist": () => requestPersistence(),

    // ── SpeechAudio ─────────────────────────────────────────────────────
    "speech.unlock": (voiceId) => {
      getVoice(voiceId as number).unlock();
    },
    "speech.resume": (voiceId) => getVoice(voiceId as number).resume(),
    "speech.play": (voiceId, handle, pcm, sampleRate, rate, lowpass) => {
      const voice = getVoice(voiceId as number);
      const id = handle as number;
      const samples =
        pcm instanceof Float32Array ? pcm : new Float32Array(pcm as ArrayLike<number>);
      const playback = voice.play(
        samples,
        sampleRate as number,
        rate as number,
        typeof lowpass === "number" ? lowpass : undefined,
        () => {},
        () => {
          playbacks.delete(id);
          ctx.post({ kind: "speech-event", handle: id, event: "ended" });
        },
        (error) => {
          playbacks.delete(id);
          ctx.post({
            kind: "speech-event",
            handle: id,
            event: "error",
            error: String((error as { message?: unknown } | null | undefined)?.message ?? error),
          });
        },
      );
      playbacks.set(id, playback);
    },
    "speech.stop": (_voiceId, handle) => {
      const id = handle as number;
      const playback = playbacks.get(id);
      if (playback) {
        playbacks.delete(id);
        playback.stop();
        playback.disconnect();
      }
    },
    "speech.dispose": (voiceId) => {
      const id = voiceId as number;
      const voice = voices.get(id);
      if (voice) {
        voices.delete(id);
        voice.dispose();
      }
    },

    // ── Dialogs ─────────────────────────────────────────────────────────
    "dialog.alert": async (message, opts) => {
      const { alertDialog } = await import("../../../dialog.ts");
      return alertDialog(message as string, resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.confirm": async (message, opts) => {
      const { confirmDialog } = await import("../../../dialog.ts");
      return confirmDialog(message as string, resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.message": async (message, opts) => {
      const { messageDialog } = await import("../../../dialog.ts");
      return messageDialog(message as string, resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.prompt": async (message, opts) => {
      const { promptDialog } = await import("../../../dialog.ts");
      return promptDialog(message as string, resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.openFile": async (opts) => {
      const { openFileDialog } = await import("../../../dialog.ts");
      return openFileDialog(resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.openFiles": async (opts) => {
      const { openFilesDialog } = await import("../../../dialog.ts");
      return openFilesDialog(resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.openFolder": async (opts) => {
      const { openFolderDialog } = await import("../../../dialog.ts");
      return openFolderDialog(resolveDialogOpts(opts, ctx.resolveWindow));
    },
    "dialog.saveFile": async (opts) => {
      const { saveFileDialog } = await import("../../../dialog.ts");
      return saveFileDialog(resolveDialogOpts(opts, ctx.resolveWindow));
    },

    // ── Notify ──────────────────────────────────────────────────────────
    "notify.show": async (id, text, opts) => {
      const { notify } = await import("../../../notify.ts");
      const handle = notify(text as string, (opts as Record<string, unknown> | undefined) ?? {});
      notifications.set(id as number, handle);
    },
    "notify.progress": async (id, text, opts) => {
      const { notifyProgress } = await import("../../../notify.ts");
      const handle = notifyProgress(
        text as string,
        (opts as Record<string, unknown> | undefined) ?? {},
      );
      notifications.set(id as number, handle);
    },
    "notify.progressUpdate": (id, progress) => {
      const handle = notifications.get(id as number);
      if (handle && "update" in handle) handle.update(progress as ProgressUpdate);
    },
    "notify.progressDone": (id, finalText) => {
      const handle = notifications.get(id as number);
      if (handle && "done" in handle)
        handle.done(typeof finalText === "string" ? finalText : undefined);
      notifications.delete(id as number);
    },
    "notify.dismiss": (id) => {
      const handle = notifications.get(id as number);
      if (handle) {
        notifications.delete(id as number);
        handle.dismiss();
      }
    },

    // ── Scripting permissions ───────────────────────────────────────────
    "permissions.load": async () => {
      const { loadPermissions } = await import("../../../scripting/internal/permissions.ts");
      return loadPermissions();
    },
    "permissions.set": async (appId, value) => {
      const { setPermission } = await import("../../../scripting/internal/permissions.ts");
      return setPermission(appId as string, value as SavedPermission | "ask");
    },

    // ── Screensaver ─────────────────────────────────────────────────────
    "screensaver.setConfig": async (partial) => {
      const { setConfig } = await import("../../../screensaver/internal/policy.ts");
      setConfig(
        partial as {
          readonly enabled?: { readonly [id: string]: boolean };
          readonly timeoutSec?: number | null;
        },
      );
    },
    "screensaver.preview": async (id) => {
      const { previewSaver } = await import("../../../screensaver/internal/policy.ts");
      return previewSaver(id as string);
    },
    "screensaver.activate": async (id) => {
      const { activateSaver } = await import("../../../screensaver/internal/policy.ts");
      activateSaver(id as string);
    },
    "screensaver.lock": async () => {
      const { lockScreen } = await import("../../../screensaver/internal/policy.ts");
      lockScreen();
    },

    // ── Typography ──────────────────────────────────────────────────────
    "typography.setMonoFont": async (id) => {
      const { setSystemMonoFont } = await import("../../../typography.ts");
      await setSystemMonoFont(id as MonoFontId);
    },
    "typography.setCodeFont": async (id) => {
      const { setSystemCodeFont } = await import("../../../typography.ts");
      await setSystemCodeFont(id as MonoFontId);
    },
    "typography.setMonoSize": async (size) => {
      const { setSystemMonoSize } = await import("../../../typography.ts");
      await setSystemMonoSize(size as number);
    },
    "typography.setCodeSize": async (size) => {
      const { setSystemCodeSize } = await import("../../../typography.ts");
      await setSystemCodeSize(size as number);
    },
  };

  return {
    handlers,
    dispose() {
      for (const playback of playbacks.values()) {
        try {
          playback.stop();
          playback.disconnect();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      playbacks.clear();
      for (const voice of voices.values()) {
        try {
          voice.dispose();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      voices.clear();
      for (const handle of notifications.values()) {
        try {
          handle.dismiss();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      notifications.clear();
    },
  };
}
