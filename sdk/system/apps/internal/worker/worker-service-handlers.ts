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
  WorkerDocumentCallback,
  WorkerDocumentCfg,
  WorkerMailPeer,
  WorkerPublicIdentity,
  WorkerRemoteDesktopState,
  WorkerVnetState,
  WorkerWebRequestLogEntry,
  WorkerWebRequestLogSnapshot,
  WorkerWindowHistoryState,
} from "../../../../gui/internal/app-worker-protocol.ts";
import type { DocumentCfg } from "../../../documents/model.ts";
import type { SessionParticipant } from "../../../files.ts";
import { EMPTY_HISTORY_TIMELINE } from "../../../../gui/internal/history-timeline.ts";
import { windowSystem } from "../../../../gui/internal/widgets/window.ts";
import {
  setWindowHistory,
  setWindowRevert,
  type WindowHistory,
  type WindowRevert,
} from "../../../windows/internal/window-policy-state.ts";
import {
  pdfFromImageSources as hostPdfFromImageSources,
  pdfFromSheet as hostPdfFromSheet,
  pdfFromText as hostPdfFromText,
  type PdfImageSource,
} from "../../../../platform/pdf-export.ts";
import { measureImage } from "../../../../platform/canvas.ts";
import type { DocumentSourceItem } from "../../../documents/model.ts";
import { Color } from "../../../../std/color.ts";
import {
  serviceStorageHost,
  type ServiceDatabaseName,
  type ServiceStoreName,
} from "../../../../platform/service-storage-host.ts";
import type { CustomDialog } from "../../../dialog.ts";
import { registerMainWorkerPreviewProvider } from "../../../mail/internal/preview-transport.ts";
import type { Window } from "../../../../gui/internal/widgets/window.ts";
import type { WidgetId, WidgetNode } from "../../../../gui/widget-kernel.ts";
import { spawnPainterWorker } from "../../../../gui/internal/painter-workers.ts";
import { createMeshHost, type MeshHost } from "../../../../gui/internal/mesh-host.ts";
import type {
  DrawingAppearance,
  DrawingFrame,
  DrawingSurfaceOptions,
  DrawingSurfaceSize,
  PainterWorkerHost,
} from "../../../../platform/drawing/thread.ts";
import type { PictureCommand } from "../../../../platform/drawing/surfaces.ts";
import type { MeshScene } from "../../../../platform/renderer/mesh-contract.ts";
import type { CanvasWorkerContext } from "../../../../platform/renderer/types.ts";
import type { WindowEffectRect } from "../../../../platform/renderer/window-effects.ts";
import type { JsonValue } from "../../../../std/json-value.ts";
import {
  pdfEngine,
  PdfOpenError,
  type PdfDocument,
  type PdfDocumentId,
} from "../../../../platform/pdf.ts";
import type { MonoFontId } from "../../../../platform/mono-font-options.ts";
import { persisted, requestPersistence } from "../../../storage.ts";
import type { SavedPermission } from "../../../scripting/internal/permissions.ts";
import type { Notification, ProgressNotification, ProgressUpdate } from "../../../notify.ts";
import { hasDesktopWindowSystem } from "../../../windows/internal/desktop-window-binding.ts";

export interface EmbeddedShadowHandle {
  readonly root: WidgetNode;
  resolveNode(workerId: WidgetId): WidgetNode | null;
  dispose(): void;
}

export interface WorkerServiceHandlerContext {
  readonly resolveWindow: (ref: WindowRef) => Window | null;
  readonly resolveWindowRef: (win: Window) => WindowRef | null;
  readonly resolveWidget: (windowRef: WindowRef, widgetId: WidgetId) => WidgetNode | null;
  readonly mountEmbeddedShadow: (ref: WindowRef, contentId: WidgetId) => EmbeddedShadowHandle;
  readonly mountWorkerPreview: (slot: WidgetNode, kind: string, envelope: unknown) => () => void;
  readonly showWindow: (ref: WindowRef) => void;
  readonly hideWindow: (ref: WindowRef) => void;
  readonly closeWindow: (ref: WindowRef) => Promise<boolean>;
  readonly openDocument: (openId: number, path: string) => Promise<void>;
  readonly invokeDocumentCallback: <T = unknown>(callback: WorkerDocumentCallback) => Promise<T>;
  readonly post: (message: Unsequenced<MainMessage>) => number;
}

export function rehydrateWorkerDocumentCfg(
  raw: WorkerDocumentCfg,
  ctx: Pick<
    WorkerServiceHandlerContext,
    "openDocument" | "resolveWindowRef" | "invokeDocumentCallback"
  >,
): DocumentCfg {
  return {
    app: raw.app,
    appLabel: raw.appLabel,
    ...(raw.draftsFolder !== undefined ? { draftsFolder: raw.draftsFolder } : {}),
    ...(raw.type !== undefined ? { type: raw.type } : {}),
    ...(raw.fileIcon !== undefined ? { fileIcon: raw.fileIcon } : {}),
    ...(raw.folderIcon !== undefined ? { folderIcon: raw.folderIcon } : {}),
    ...(raw.canCreate !== undefined ? { canCreate: raw.canCreate } : {}),
    ...(raw.fileAccept !== undefined ? { fileAccept: raw.fileAccept } : {}),
    ...(raw.startFolder !== undefined ? { startFolder: raw.startFolder } : {}),
    ...(raw.draftBody !== undefined ? { draftBody: raw.draftBody } : {}),
    ...(raw.templates !== undefined
      ? {
          templates: raw.templates.map((template) => {
            const draftBodyId = template.draftBodyId;
            return {
              id: template.id,
              title: template.title,
              ...(template.description !== undefined ? { description: template.description } : {}),
              icon: template.icon,
              ...(draftBodyId !== undefined
                ? {
                    draftBody: () =>
                      ctx.invokeDocumentCallback({
                        type: "template-draft-body",
                        callbackId: draftBodyId,
                      }),
                  }
                : {}),
            };
          }),
        }
      : {}),
    ...(raw.sources !== undefined
      ? {
          sources: raw.sources.map((source) => ({
            id: source.id,
            label: source.label,
            list: () =>
              ctx.invokeDocumentCallback<readonly DocumentSourceItem[]>({
                type: "source-list",
                callbackId: source.listId,
              }),
          })),
        }
      : {}),
    ...(raw.helpId !== undefined
      ? (() => {
          const helpId = raw.helpId;
          return {
            help: () => {
              void ctx
                .invokeDocumentCallback({
                  type: "document-help",
                  callbackId: helpId,
                })
                .catch(() => undefined);
            },
          };
        })()
      : {}),
    ...(raw.beforeCloseId !== undefined
      ? {
          beforeClose: async (win: Window) => {
            const ref = ctx.resolveWindowRef(win);
            if (ref === null || raw.beforeCloseId === undefined) return;
            await ctx.invokeDocumentCallback({
              type: "before-close",
              callbackId: raw.beforeCloseId,
              window: ref,
            });
          },
        }
      : {}),
    ...(raw.exporter !== undefined
      ? {
          exporter: {
            formats: [...raw.exporter.formats],
            ...(raw.exporter.recovery ? { recovery: raw.exporter.recovery } : {}),
            build: async (win: Window, formatId: string) => {
              const ref = ctx.resolveWindowRef(win);
              if (ref === null || !raw.exporter) return null;
              return ctx.invokeDocumentCallback({
                type: "export-build",
                callbackId: raw.exporter.buildId,
                window: ref,
                format: formatId,
              });
            },
          },
        }
      : {}),
    open: (path?: string) => (path ? ctx.openDocument(raw.openId, path) : Promise.resolve()),
  };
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
  readonly identity?: WorkerPublicIdentity | null;
  readonly mailPeers?: readonly WorkerMailPeer[];
  readonly wrenBootstrapUrl?: string;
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
  pushIdentity(identity: WorkerPublicIdentity | null): void;
  pushMailPeers(peers: readonly WorkerMailPeer[]): void;
  pushRoomEvent(roomId: number, event: "join" | "leave", peerId: string): void;
  pushRoomMessage(
    roomId: number,
    channel: string,
    binary: boolean,
    from: string,
    data: unknown,
    meta: unknown,
  ): void;
}

export interface DesktopWorkerStateSubscription {
  refreshBeforeShow(): void;
  refreshYorenetRelayCount(): void;
  setWebRequestLogSubscribed(active: boolean): void;
  handleService?(name: string, args: readonly unknown[]): Promise<unknown> | undefined;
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
  const customDialogs = new Map<number, CustomDialog>();
  const pendingCustomShadows = new Map<
    WindowRef,
    ReturnType<WorkerServiceHandlerContext["mountEmbeddedShadow"]>
  >();
  const ownedTrayIds = new Set<string>();
  const registeredPreviewCleanups: Array<() => void> = [];
  let nextMountedPreviewId = 0;
  const mountedPreviews = new Map<number, () => void>();

  // Owned canvas painter workers: terminated when the worker exits.
  const painterWorkers = new Map<
    number,
    {
      readonly host: PainterWorkerHost;
      readonly surfaces: Map<number, number>;
      readonly unsubs: Array<() => void>;
    }
  >();

  // Owned 3D mesh hosts: disposed when the worker exits.
  const meshHosts = new Map<number, MeshHost>();

  // Owned open PDF documents & pending password prompts: closed on exit.
  const pdfDocs = new Map<PdfDocumentId, PdfDocument>();
  const pdfPasswordWaiters = new Map<number, (password: string | null) => void>();

  // Mirrored window history & revert proxies (cleaned up when window or worker ends).
  interface MainHistoryMirror {
    state: WorkerWindowHistoryState;
    readonly listeners: Set<() => void>;
    readonly proxy: WindowHistory;
  }
  const historyMirrors = new Map<WindowRef, MainHistoryMirror>();
  interface MainRevertMirror {
    enabled: boolean;
    readonly stopPalette: () => void;
    readonly proxy: WindowRevert;
  }
  const revertMirrors = new Map<WindowRef, MainRevertMirror>();

  // Mirrored CodeEditor collaboration sessions on main (disposed on worker exit).
  interface MainCollabMirror {
    readonly applyWorkerUpdate: (update: Uint8Array) => void;
    readonly applyWorkerAwareness: (bytes: Uint8Array) => void;
    readonly dispose: () => void;
  }
  const collabMirrors = new Map<string, MainCollabMirror>();
  const COLLAB_MIRROR_ORIGIN = Symbol("code-editor-collab-main-mirror");

  const toDocumentCfg = (raw: WorkerDocumentCfg) => rehydrateWorkerDocumentCfg(raw, ctx);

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
    "clipboard.copyText": async (text) => {
      const { copyText } = await import("../../../clipboard.ts");
      await copyText(text as string);
    },

    // ── PDF export & Canvas image host ──────────────────────────────────
    "pdfExport.text": (text) => hostPdfFromText(typeof text === "string" ? text : ""),
    "pdfExport.sheet": (sheet, opts) =>
      hostPdfFromSheet(sheet, opts as { readonly background?: string } | undefined),
    "pdfExport.imageSources": (sources) =>
      hostPdfFromImageSources(Array.isArray(sources) ? (sources as readonly PdfImageSource[]) : []),
    "canvasImage.measureImage": (src) => measureImage(typeof src === "string" ? src : ""),

    // ── URL dispatch & file opener ──────────────────────────────────────
    "urls.dispatchUrl": async (raw) => {
      const { dispatchUrl } = await import("../../../urls.ts");
      return dispatchUrl(typeof raw === "string" ? raw : "");
    },
    "files.openEntry": (entry, parentRef) => {
      const handler = desktopWorkerServiceHandler("files.openEntry");
      if (!handler) throw new Error("files.openEntry is not available in this host");
      const parent = typeof parentRef === "number" ? ctx.resolveWindow(parentRef) : null;
      return handler(entry, parent);
    },
    "files.openEntryWith": (appId, entry, parentRef) => {
      const handler = desktopWorkerServiceHandler("files.openEntryWith");
      if (!handler) throw new Error("files.openEntryWith is not available in this host");
      const parent = typeof parentRef === "number" ? ctx.resolveWindow(parentRef) : null;
      return handler(appId, entry, parent);
    },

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
    "dialog.color": async (colorStr, opts) => {
      const { colorDialog } = await import("../../../dialog.ts");
      const initial = typeof colorStr === "string" ? (Color.parse(colorStr) ?? null) : null;
      const picked = await colorDialog(initial, resolveDialogOpts(opts, ctx.resolveWindow));
      return picked ? picked.toString() : null;
    },
    "dialog.prepareCustom": (bodyRef, bodyContentId) => {
      const ref = bodyRef as WindowRef;
      const prev = pendingCustomShadows.get(ref);
      if (prev) prev.dispose();
      pendingCustomShadows.set(ref, ctx.mountEmbeddedShadow(ref, bodyContentId as WidgetId));
    },
    "dialog.custom": (dialogId, bodyRef, bodyContentId, initialFocusId, opts) => {
      const id = dialogId as number;
      const ref = bodyRef as WindowRef;
      const shadow =
        pendingCustomShadows.get(ref) ?? ctx.mountEmbeddedShadow(ref, bodyContentId as WidgetId);
      pendingCustomShadows.delete(ref);
      return (async () => {
        try {
          const { customDialog } = await import("../../../dialog.ts");
          const resolved = resolveDialogOpts(opts, ctx.resolveWindow);
          const focusNode =
            typeof initialFocusId === "number"
              ? shadow.resolveNode(initialFocusId as WidgetId)
              : null;
          const dialog = customDialog({
            ...resolved,
            body: shadow.root,
            ...(focusNode ? { initialFocus: focusNode } : {}),
          });
          customDialogs.set(id, dialog);
          try {
            return await dialog.result();
          } finally {
            customDialogs.delete(id);
          }
        } finally {
          shadow.dispose();
        }
      })();
    },
    "dialog.customAction": (dialogId, action, value) => {
      const dialog = customDialogs.get(dialogId as number);
      if (!dialog) return;
      if (action === "setPrimaryEnabled") dialog.setPrimaryEnabled(Boolean(value));
      else if (action === "accept") dialog.accept();
      else if (action === "dismiss") dialog.dismiss();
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
    "notify.show": async (id, text, opts, hasAction) => {
      const { notify } = await import("../../../notify.ts");
      const nid = id as number;
      const onAction = hasAction
        ? (label: string) => {
            notifications.delete(nid);
            ctx.post({ kind: "notify-action", id: nid, label });
          }
        : undefined;
      const handle = notify(
        text as string,
        (opts as Record<string, unknown> | undefined) ?? {},
        onAction,
      );
      notifications.set(nid, handle);
    },
    "notify.progress": async (id, text, opts, hasAction) => {
      const { notifyProgress } = await import("../../../notify.ts");
      const nid = id as number;
      const onAction = hasAction
        ? (label: string) => {
            ctx.post({ kind: "notify-action", id: nid, label });
          }
        : undefined;
      const handle = notifyProgress(
        text as string,
        (opts as Record<string, unknown> | undefined) ?? {},
        onAction,
      );
      notifications.set(nid, handle);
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

    // ── Canvas painter workers ──────────────────────────────────────────
    "painterWorker.spawn": (hostId, url) => {
      const id = hostId as number;
      const host = spawnPainterWorker(url as string);
      const unsubs = [
        host.onMessage((data) => {
          ctx.post({ kind: "painter-event", hostId: id, event: "message", data });
        }),
        host.onError((message) => {
          ctx.post({ kind: "painter-event", hostId: id, event: "error", message });
        }),
      ];
      painterWorkers.set(id, { host, surfaces: new Map(), unsubs });
    },
    "painterWorker.post": (hostId, data) => {
      painterWorkers.get(hostId as number)?.host.post(data as JsonValue);
    },
    "painterWorker.attach": (
      hostId,
      surfaceId,
      windowRef,
      widgetId,
      width,
      height,
      size,
      appearance,
      options,
    ) => {
      const entry = painterWorkers.get(hostId as number);
      if (!entry) throw new Error(`Unknown painter worker ${String(hostId)}`);
      const node = ctx.resolveWidget(windowRef as WindowRef, widgetId as WidgetId);
      if (!node || node.lifecycle !== "mounted" || !node._root)
        throw new Error(`Canvas widget ${String(widgetId)} is not mounted`);
      const begin = node._root.command({
        type: "canvas-surface",
        id: node.id,
        action: { type: "begin-drawing", width: width as number, height: height as number },
      });
      if (begin.type !== "canvas-drawing")
        throw new Error("Main renderer returned no canvas drawing target");
      const realTarget = begin.target;
      const sid = surfaceId as number;
      const hid = hostId as number;
      const realSurface = entry.host.thread.attach(
        realTarget,
        size as DrawingSurfaceSize,
        appearance as DrawingAppearance,
        {
          picture: (value) => {
            if (node.lifecycle !== "mounted" || !node._root) return;
            node._root.command({
              type: "canvas-surface",
              id: node.id,
              action: { type: "drawing-picture", value },
            });
          },
          committed: () => {
            if (realTarget.displayPaced && node.lifecycle === "mounted" && node._root) {
              node._root.command({
                type: "canvas-surface",
                id: node.id,
                action: { type: "worker-frame-committed" },
              });
            }
            ctx.post({ kind: "painter-event", hostId: hid, surfaceId: sid, event: "committed" });
          },
          idle: (timing) => {
            ctx.post({
              kind: "painter-event",
              hostId: hid,
              surfaceId: sid,
              event: "idle",
              ...(timing ? { timing } : {}),
            });
          },
        },
        options as DrawingSurfaceOptions | undefined,
      );
      entry.surfaces.set(sid, realSurface);
    },
    "painterWorker.resize": (hostId, surfaceId, size) => {
      const entry = painterWorkers.get(hostId as number);
      const realSurface = entry?.surfaces.get(surfaceId as number);
      if (entry && realSurface !== undefined)
        entry.host.thread.resize(realSurface, size as DrawingSurfaceSize);
    },
    "painterWorker.appearance": (hostId, surfaceId, appearance) => {
      const entry = painterWorkers.get(hostId as number);
      const realSurface = entry?.surfaces.get(surfaceId as number);
      if (entry && realSurface !== undefined)
        entry.host.thread.appearance(realSurface, appearance as DrawingAppearance);
    },
    "painterWorker.picture": (hostId, surfaceId, frame, picture) => {
      const entry = painterWorkers.get(hostId as number);
      const realSurface = entry?.surfaces.get(surfaceId as number);
      if (entry && realSurface !== undefined)
        entry.host.thread.picture(realSurface, frame as number, picture as PictureCommand[]);
    },
    "painterWorker.read": (hostId, surfaceId) => {
      const entry = painterWorkers.get(hostId as number);
      const realSurface = entry?.surfaces.get(surfaceId as number);
      if (!entry || realSurface === undefined || !entry.host.thread.read)
        return Promise.reject(new Error("Canvas: its drawing thread cannot read pixels back"));
      return entry.host.thread.read(realSurface);
    },
    "painterWorker.frame": (hostId, surfaceId, frame) => {
      const entry = painterWorkers.get(hostId as number);
      const realSurface = entry?.surfaces.get(surfaceId as number);
      if (entry && realSurface !== undefined)
        entry.host.thread.frame?.(realSurface, frame as DrawingFrame);
    },
    "painterWorker.detach": (hostId, surfaceId) => {
      const entry = painterWorkers.get(hostId as number);
      const sid = surfaceId as number;
      const realSurface = entry?.surfaces.get(sid);
      if (entry && realSurface !== undefined) {
        entry.surfaces.delete(sid);
        entry.host.thread.detach(realSurface);
      }
    },
    "painterWorker.terminate": (hostId) => {
      const id = hostId as number;
      const entry = painterWorkers.get(id);
      if (!entry) return;
      painterWorkers.delete(id);
      for (const unsub of entry.unsubs) unsub();
      entry.surfaces.clear();
      entry.host.terminate();
    },

    // ── 3D Mesh host ────────────────────────────────────────────────────
    "mesh.create": (
      meshId,
      windowRef,
      widgetId,
      width,
      height,
      context,
      scene,
      cssWidth,
      cssHeight,
      dpr,
    ) => {
      const id = meshId as number;
      const node = ctx.resolveWidget(windowRef as WindowRef, widgetId as WidgetId);
      if (!node || node.lifecycle !== "mounted" || !node._root)
        throw new Error(`Mesh canvas widget ${String(widgetId)} is not mounted`);
      const transferred = node._root.command({
        type: "canvas-surface",
        id: node.id,
        action: {
          type: "transfer-to-worker",
          width: width as number,
          height: height as number,
          context: context as CanvasWorkerContext,
        },
      });
      if (transferred.type !== "canvas-transfer")
        throw new Error("Main renderer returned no canvas transfer for MeshView");
      const host = createMeshHost(
        transferred.transfer,
        scene as MeshScene,
        cssWidth as number,
        cssHeight as number,
        dpr as number,
        () => {
          if (node.lifecycle !== "mounted" || !node._root) return;
          node._root.command({
            type: "canvas-surface",
            id: node.id,
            action: { type: "worker-frame-committed" },
          });
        },
        (message) => {
          ctx.post({ kind: "mesh-event", meshId: id, event: "failed", message });
        },
        () => {},
      );
      meshHosts.set(id, host);
    },
    "mesh.update": (meshId, scene) => {
      meshHosts.get(meshId as number)?.update(scene as MeshScene);
    },
    "mesh.resize": (meshId, width, height, dpr) => {
      meshHosts.get(meshId as number)?.resize(width as number, height as number, dpr as number);
    },
    "mesh.frameDue": (meshId) => {
      meshHosts.get(meshId as number)?.frameDue();
    },
    "mesh.run": (meshId, running) => {
      meshHosts.get(meshId as number)?.run(Boolean(running));
    },
    "mesh.dispose": async (meshId) => {
      const id = meshId as number;
      const host = meshHosts.get(id);
      if (!host) return;
      meshHosts.delete(id);
      await host.dispose();
    },

    // ── PDF engine ──────────────────────────────────────────────────────
    "pdf.open": async (requestId, rawBytes) => {
      const id = requestId as number;
      const bytes =
        rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes as ArrayBufferLike);
      try {
        const doc = await pdfEngine().open(bytes, {
          password: (retry) =>
            new Promise<string | null>((resolve) => {
              pdfPasswordWaiters.set(id, resolve);
              ctx.post({ kind: "pdf-password", requestId: id, retry });
            }),
        });
        pdfPasswordWaiters.delete(id);
        pdfDocs.set(doc.id, doc);
        return { ok: true, id: doc.id, pageSizes: doc.pageSizes };
      } catch (error) {
        pdfPasswordWaiters.delete(id);
        if (error instanceof PdfOpenError) {
          return { ok: false, reason: error.reason, message: error.message };
        }
        return {
          ok: false,
          reason: "invalid",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    "pdf.passwordReply": (requestId, password) => {
      const id = requestId as number;
      const resolve = pdfPasswordWaiters.get(id);
      pdfPasswordWaiters.delete(id);
      resolve?.(typeof password === "string" ? password : null);
    },
    "pdf.outline": (docId) => {
      const doc = pdfDocs.get(docId as PdfDocumentId);
      if (!doc) throw new Error("PDF document is closed");
      return doc.outline();
    },
    "pdf.pageText": (docId, page) => {
      const doc = pdfDocs.get(docId as PdfDocumentId);
      if (!doc) throw new Error("PDF document is closed");
      return doc.pageText(page as number);
    },
    "pdf.close": (docId) => {
      const id = docId as PdfDocumentId;
      const doc = pdfDocs.get(id);
      if (!doc) return;
      pdfDocs.delete(id);
      doc.close();
    },
    "pdf.rasterize": (docId, page, scale) =>
      pdfEngine().rasterize(docId as PdfDocumentId, page as number, scale as number),
    "pdf.textRuns": (docId, page) => pdfEngine().textRuns(docId as PdfDocumentId, page as number),

    // ── Window actions (show/hide/close groups & single windows) ────────
    "windows.showGroup": async (ref, opts) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      if (!hasDesktopWindowSystem()) {
        ctx.showWindow(ref as WindowRef);
        return;
      }
      const { showWindowGroup } = await import("../../../windows.ts");
      showWindowGroup(win, (opts as { bringToFront?: boolean } | undefined) ?? {});
    },
    "windows.hideGroup": async (ref, opts) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      if (!hasDesktopWindowSystem()) {
        ctx.hideWindow(ref as WindowRef);
        return;
      }
      const { hideWindowGroup } = await import("../../../windows.ts");
      hideWindowGroup(win, (opts as { skipDirtyCheck?: boolean } | undefined) ?? {});
    },
    "windows.destroyGroup": async (ref, opts) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      if (!hasDesktopWindowSystem()) {
        await ctx.closeWindow(ref as WindowRef);
        return;
      }
      const { destroyWindowGroup } = await import("../../../windows.ts");
      destroyWindowGroup(win, (opts as { origin?: WindowEffectRect | null } | undefined) ?? {});
    },
    "windows.closeWindow": async (ref, opts) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return false;
      if (!hasDesktopWindowSystem()) return ctx.closeWindow(ref as WindowRef);
      const { closeWindow } = await import("../../../windows.ts");
      return closeWindow(win, (opts as { origin?: WindowEffectRect | null } | undefined) ?? {});
    },
    "windows.showSingle": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      if (!hasDesktopWindowSystem()) {
        ctx.showWindow(ref as WindowRef);
        return;
      }
      const { showSingleWindow } = await import("../../../windows.ts");
      showSingleWindow(win);
    },
    "windows.hideSingle": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      if (!hasDesktopWindowSystem()) {
        ctx.hideWindow(ref as WindowRef);
        return;
      }
      const { hideSingleWindow } = await import("../../../windows.ts");
      hideSingleWindow(win);
    },
    "windows.requestAttention": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win || !hasDesktopWindowSystem()) return;
      const { requestAttention } = await import("../../../windows.ts");
      requestAttention(win);
    },
    "windows.setDirty": async (ref, dirty) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win || !hasDesktopWindowSystem()) return;
      const { setWindowDirty } = await import("../../../windows.ts");
      setWindowDirty(win, Boolean(dirty));
    },
    "windows.setOwner": async (ownedRef, ownerRef, opts) => {
      const owned = ctx.resolveWindow(ownedRef as WindowRef);
      const owner = ctx.resolveWindow(ownerRef as WindowRef);
      if (!owned || !owner || !hasDesktopWindowSystem()) return;
      const { desktopWindowSystem } =
        await import("../../../windows/internal/desktop-window-binding.ts");
      desktopWindowSystem().setOwner(owned, owner, (opts as { tool?: boolean } | undefined) ?? {});
    },
    "windows.bringToFront": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win || !hasDesktopWindowSystem()) return;
      const { desktopWindowSystem } =
        await import("../../../windows/internal/desktop-window-binding.ts");
      desktopWindowSystem().bringToFront(win);
    },
    "windows.setHistory": (refArg, rawState) => {
      const ref = refArg as WindowRef;
      const win = ctx.resolveWindow(ref);
      if (!win) return;
      if (rawState === null) {
        historyMirrors.delete(ref);
        setWindowHistory(win, null);
        return;
      }
      const next = rawState as WorkerWindowHistoryState;
      const existing = historyMirrors.get(ref);
      if (existing) {
        existing.state = next;
        for (const listener of Array.from(existing.listeners)) listener();
        return;
      }
      const listeners = new Set<() => void>();
      const mirror: MainHistoryMirror = {
        state: next,
        listeners,
        proxy: {
          canUndo: () => mirror.state.canUndo,
          canRedo: () => mirror.state.canRedo,
          undo: () => {
            void ctx
              .invokeDocumentCallback({ type: "history-action", window: ref, action: "undo" })
              .catch(() => undefined);
          },
          redo: () => {
            void ctx
              .invokeDocumentCallback({ type: "history-action", window: ref, action: "redo" })
              .catch(() => undefined);
          },
          ...(next.hasTimeline
            ? {
                timeline: () => mirror.state.timeline ?? EMPTY_HISTORY_TIMELINE,
              }
            : {}),
          ...(next.hasJumpTo
            ? {
                jumpTo: (position: number) => {
                  void ctx
                    .invokeDocumentCallback({
                      type: "history-action",
                      window: ref,
                      action: "jumpTo",
                      position,
                    })
                    .catch(() => undefined);
                },
              }
            : {}),
          ...(next.hasRecord
            ? {
                record: (label) => {
                  void ctx
                    .invokeDocumentCallback({
                      type: "history-action",
                      window: ref,
                      action: "record",
                      label,
                    })
                    .catch(() => undefined);
                },
              }
            : {}),
          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        },
      };
      historyMirrors.set(ref, mirror);
      setWindowHistory(win, mirror.proxy);
    },
    "windows.setRevert": (refArg, presentArg, enabledArg) => {
      const ref = refArg as WindowRef;
      const win = ctx.resolveWindow(ref);
      if (!win) return;
      const prev = revertMirrors.get(ref);
      if (!presentArg) {
        if (prev) {
          prev.stopPalette();
          revertMirrors.delete(ref);
        }
        setWindowRevert(win, null);
        return;
      }
      if (prev) {
        prev.enabled = Boolean(enabledArg);
        return;
      }
      const mirror: MainRevertMirror = {
        enabled: Boolean(enabledArg),
        stopPalette: windowSystem(win).onPaletteOpening(async () => {
          try {
            const live = await ctx.invokeDocumentCallback<boolean>({
              type: "revert-action",
              window: ref,
              action: "enabled",
            });
            mirror.enabled = live;
          } catch {
            /* Keep cached value if worker is tearing down. */
          }
        }),
        proxy: {
          enabled: () => mirror.enabled,
          flush: async () => {
            await ctx.invokeDocumentCallback({
              type: "revert-action",
              window: ref,
              action: "flush",
            });
          },
          apply: async () => {
            await ctx.invokeDocumentCallback({
              type: "revert-action",
              window: ref,
              action: "apply",
            });
          },
        },
      };
      revertMirrors.set(ref, mirror);
      setWindowRevert(win, mirror.proxy);
    },

    // ── Document dialogs & chrome state ─────────────────────────────────
    "documents.choose": async (rawCfg, rawOpts) => {
      const { chooseDocument } = await import("../../../documents.ts");
      const opts = (rawOpts as { parentRef?: WindowRef; tab?: "new" | "open" } | undefined) ?? {};
      const parent = typeof opts.parentRef === "number" ? ctx.resolveWindow(opts.parentRef) : null;
      return chooseDocument(toDocumentCfg(rawCfg as WorkerDocumentCfg), {
        ...(parent ? { parent } : {}),
        ...(opts.tab ? { tab: opts.tab } : {}),
      });
    },
    "documents.launch": async (app, rawCfg, rawOpts) => {
      const { launchDocumentDialog } = await import("../../../documents.ts");
      const opts = (rawOpts as { tab?: "new" | "open" } | undefined) ?? {};
      return launchDocumentDialog(app as string, toDocumentCfg(rawCfg as WorkerDocumentCfg), opts);
    },
    "documents.markEdited": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const { markDocumentEdited } = await import("../../../documents.ts");
      markDocumentEdited(win);
    },
    "documents.saved": async (ref) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const { documentSaved } = await import("../../../documents.ts");
      documentSaved(win);
    },
    "documents.saveFailed": async (ref, rawErr) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const info = (rawErr as { message?: string; code?: string } | undefined) ?? {};
      const error = Object.assign(
        new Error(info.message ?? "Save failed"),
        info.code ? { code: info.code } : {},
      );
      const { documentSaveFailed } = await import("../../../documents.ts");
      documentSaveFailed(win, error);
    },
    "documents.noteParticipants": async (ref, people) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const { noteDocumentParticipants } = await import("../../../documents.ts");
      noteDocumentParticipants(win, Array.isArray(people) ? (people as SessionParticipant[]) : []);
    },
    "documents.markRestoredEdited": async (rawCfg, id, add) => {
      const cfg = rawCfg as { app: string; draftsFolder?: string };
      const { markRestoredDocumentEdited, unmarkRestoredDocumentEdited } =
        await import("../../../documents/model.ts");
      const { boundFileSystem } = await import("../../../files/internal/files-binding.ts");
      const docCfg: DocumentCfg = {
        app: cfg.app,
        appLabel: cfg.app,
        ...(cfg.draftsFolder ? { draftsFolder: cfg.draftsFolder } : {}),
        vfs: boundFileSystem(),
        open: () => undefined,
      };
      if (add) markRestoredDocumentEdited(docCfg, String(id));
      else unmarkRestoredDocumentEdited(docCfg, String(id));
    },
    "documents.nameVersion": async (ref, vid, current) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const { nameDocumentVersion } = await import("../../../documents.ts");
      await nameDocumentVersion(
        win,
        typeof vid === "number" ? vid : undefined,
        typeof current === "string" ? current : null,
      );
    },
    "documents.restoreVersion": async (ref, vid, ts, name) => {
      const win = ctx.resolveWindow(ref as WindowRef);
      if (!win) return;
      const { restoreDocumentVersion } = await import("../../../documents.ts");
      await restoreDocumentVersion(
        win,
        vid as number,
        ts as number,
        typeof name === "string" ? name : null,
      );
    },
    "documents.setHistoryHost": async (refArg, active) => {
      const ref = refArg as WindowRef;
      const win = ctx.resolveWindow(ref);
      if (!win) return;
      const { setDocumentHistoryHost } =
        await import("../../../documents/internal/document-history.ts");
      setDocumentHistoryHost(
        win,
        active
          ? () => {
              void ctx
                .invokeDocumentCallback({ type: "history-host-show", window: ref })
                .catch(() => undefined);
            }
          : null,
      );
    },

    // ── CodeEditor collaboration mirror ─────────────────────────────────
    "codeEditorCollab.create": async (textNameArg, initialUpdateArg, initialAwarenessArg) => {
      const [{ Y, awarenessProtocol }, { createCodeEditorCollaboration }] = await Promise.all([
        import("../../../../../vendor/yjs/yjs.mjs"),
        import("../../../../gui/code-editor-collaboration.ts"),
      ]);
      const textName = typeof textNameArg === "string" && textNameArg ? textNameArg : "content";
      const ydoc = new Y.Doc();
      const yText = ydoc.getText(textName);
      if (initialUpdateArg instanceof Uint8Array && initialUpdateArg.byteLength > 0) {
        Y.applyUpdate(ydoc, initialUpdateArg, COLLAB_MIRROR_ORIGIN);
      }
      const awareness = new awarenessProtocol.Awareness(ydoc);
      // Seed a plain object local state so TextCollaboration.publish() populates cursor/yoreSelections.
      awareness.setLocalState({});
      if (initialAwarenessArg instanceof Uint8Array && initialAwarenessArg.byteLength > 0) {
        awarenessProtocol.applyAwarenessUpdate(
          awareness,
          initialAwarenessArg,
          COLLAB_MIRROR_ORIGIN,
        );
      }
      const undoManager = new Y.UndoManager(yText);
      const collab = await createCodeEditorCollaboration({ text: yText, awareness, undoManager });
      const id = collab.id;
      let disposed = false;
      let lastCursorKey = "";
      const onDocUpdate = (update: Uint8Array, origin: unknown) => {
        if (disposed || origin === COLLAB_MIRROR_ORIGIN) return;
        ctx.post({ kind: "code-editor-collab-update", id, update });
      };
      const onAwarenessChange = () => {
        if (disposed) return;
        const local: unknown = awareness.getLocalState();
        if (!local || typeof local !== "object" || Array.isArray(local)) return;
        const record = local as Record<string, unknown>;
        const cursor = record.cursor ?? null;
        const yoreSelections = record.yoreSelections ?? null;
        const key = JSON.stringify({ cursor, yoreSelections });
        if (key === lastCursorKey) return;
        lastCursorKey = key;
        ctx.post({ kind: "code-editor-collab-awareness", id, cursor, yoreSelections });
      };
      ydoc.on("update", onDocUpdate);
      awareness.on("change", onAwarenessChange);
      const mirror: MainCollabMirror = {
        applyWorkerUpdate(update) {
          if (disposed) return;
          Y.applyUpdate(ydoc, update, COLLAB_MIRROR_ORIGIN);
        },
        applyWorkerAwareness(bytes) {
          if (disposed) return;
          awarenessProtocol.applyAwarenessUpdate(awareness, bytes, COLLAB_MIRROR_ORIGIN);
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          collabMirrors.delete(id);
          ydoc.off("update", onDocUpdate);
          awareness.off("change", onAwarenessChange);
          try {
            collab.dispose();
          } catch {
            /* Best-effort teardown. */
          }
          try {
            undoManager.destroy();
          } catch {
            /* Best-effort teardown. */
          }
          try {
            awareness.destroy();
          } catch {
            /* Best-effort teardown. */
          }
          try {
            ydoc.destroy();
          } catch {
            /* Best-effort teardown. */
          }
        },
      };
      collabMirrors.set(id, mirror);
      return id;
    },
    "codeEditorCollab.update": (id, update) => {
      if (typeof id === "string" && update instanceof Uint8Array) {
        collabMirrors.get(id)?.applyWorkerUpdate(update);
      }
    },
    "codeEditorCollab.awareness": (id, bytes) => {
      if (typeof id === "string" && bytes instanceof Uint8Array) {
        collabMirrors.get(id)?.applyWorkerAwareness(bytes);
      }
    },
    "codeEditorCollab.dispose": (id) => {
      if (typeof id === "string") collabMirrors.get(id)?.dispose();
    },

    // ── Service storage (programDatabase: beacon, chat, …) ───────────────
    "serviceStorage.get": async (database, store, key) => {
      const db = database as ServiceDatabaseName;
      const st = store as ServiceStoreName;
      return serviceStorageHost().transaction(db, [st], "readonly", (tx) =>
        tx.get(st, key as string),
      );
    },
    "serviceStorage.entries": async (database, store, prefix) => {
      const db = database as ServiceDatabaseName;
      const st = store as ServiceStoreName;
      return serviceStorageHost().transaction(db, [st], "readonly", (tx) =>
        tx.entries(st, typeof prefix === "string" ? prefix : undefined),
      );
    },
    "serviceStorage.commit": async (database, stores, rawOps) => {
      const db = database as ServiceDatabaseName;
      const storeList = stores as ServiceStoreName[];
      const ops = rawOps as Array<{
        readonly op: "put" | "delete" | "clear";
        readonly store: ServiceStoreName;
        readonly key?: string;
        readonly value?: unknown;
      }>;
      await serviceStorageHost().transaction(db, storeList, "readwrite", async (tx) => {
        for (const op of ops) {
          if (op.op === "put" && op.key !== undefined) await tx.put(op.store, op.key, op.value);
          else if (op.op === "delete" && op.key !== undefined) await tx.delete(op.store, op.key);
          else if (op.op === "clear") await tx.clear(op.store);
        }
      });
    },

    // ── System tray ─────────────────────────────────────────────────────
    "tray.add": async (id, rawSpec) => {
      const trayMod = await import("../../../tray.ts");
      const spec: Record<string, unknown> = {
        ...(rawSpec as Record<string, unknown>),
        id: id as string,
      };
      if (typeof spec.color === "string") spec.color = Color.parse(spec.color) ?? undefined;
      ownedTrayIds.add(id as string);
      trayMod.add(spec as unknown as Parameters<typeof trayMod.add>[0]);
    },
    "tray.update": async (id, rawPatch) => {
      const trayMod = await import("../../../tray.ts");
      const patch = { ...(rawPatch as Record<string, unknown>) };
      if (typeof patch.color === "string") patch.color = Color.parse(patch.color) ?? undefined;
      trayMod.update(id as string, patch as Parameters<typeof trayMod.update>[1]);
    },
    "tray.flashActivity": async (id) => {
      const trayMod = await import("../../../tray.ts");
      trayMod.flashActivity(id as string);
    },
    "tray.remove": async (id) => {
      const trayMod = await import("../../../tray.ts");
      ownedTrayIds.delete(id as string);
      trayMod.remove(id as string);
    },
    "tray.setPixels": async (id, width, height, rgba) => {
      const trayMod = await import("../../../tray.ts");
      trayMod.setPixels(
        id as string,
        width as number,
        height as number,
        rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba as ArrayBufferLike),
      );
    },
    "tray.setClickHandler": async (id, active) => {
      const trayMod = await import("../../../tray.ts");
      const key = id as string;
      if (active) {
        trayMod.onClick(key, (sample) => {
          ctx.post({ kind: "tray-event", id: key, event: "click", sample });
        });
      } else {
        const { setHandler } = await import("../../../tray/internal/model.ts");
        setHandler(key, "click", null);
      }
    },
    "tray.setContextHandler": async (id, active) => {
      const trayMod = await import("../../../tray.ts");
      const key = id as string;
      if (active) {
        trayMod.onContextMenu(key, (sample) => {
          ctx.post({ kind: "tray-event", id: key, event: "context-menu", sample });
        });
      } else {
        const { setHandler } = await import("../../../tray/internal/model.ts");
        setHandler(key, "contextMenu", null);
      }
    },

    // ── Cross-process Mail previews ─────────────────────────────────────
    "mailPreviews.register": (kind) => {
      const previewKind = kind as string;
      const cleanup = registerMainWorkerPreviewProvider(previewKind, {
        mount: (slot, k, envelope) => ctx.mountWorkerPreview(slot, k, envelope),
      });
      registeredPreviewCleanups.push(cleanup);
    },
    "mailPreviews.ensureOwner": async (ownerId) => {
      const { ensureMailPreviewOwner } = await import("../../../mail/previews.ts");
      await ensureMailPreviewOwner(ownerId as string);
    },
    "mailPreviews.mount": async (windowRef, slotWidgetId, kind, envelope) => {
      const slot = ctx.resolveWidget(windowRef as WindowRef, slotWidgetId as WidgetId);
      if (!slot) return { mounted: false };
      const { mountMainPreview } = await import("../../../mail/previews.ts");
      const dispose = mountMainPreview(slot, kind as string, envelope);
      if (!dispose) return { mounted: false };
      const previewId = ++nextMountedPreviewId;
      mountedPreviews.set(previewId, dispose);
      return { mounted: true, previewId };
    },
    "mailPreviews.unmount": (previewId) => {
      const id = previewId as number;
      const dispose = mountedPreviews.get(id);
      if (!dispose) return;
      mountedPreviews.delete(id);
      try {
        dispose();
      } catch {
        /* Best-effort teardown. */
      }
    },
  };

  return {
    handlers,
    dispose() {
      for (const cleanup of registeredPreviewCleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          /* Best-effort teardown. */
        }
      }
      for (const dispose of mountedPreviews.values()) {
        try {
          dispose();
        } catch {
          /* Best-effort teardown. */
        }
      }
      mountedPreviews.clear();
      for (const dialog of customDialogs.values()) {
        try {
          dialog.dismiss();
        } catch {
          /* Best-effort teardown. */
        }
      }
      customDialogs.clear();
      for (const shadow of pendingCustomShadows.values()) {
        try {
          shadow.dispose();
        } catch {
          /* Best-effort teardown. */
        }
      }
      pendingCustomShadows.clear();
      if (ownedTrayIds.size > 0) {
        const ids = [...ownedTrayIds];
        ownedTrayIds.clear();
        void import("../../../tray.ts")
          .then((trayMod) => {
            for (const id of ids) trayMod.remove(id);
          })
          .catch(() => undefined);
      }
      for (const resolve of pdfPasswordWaiters.values()) {
        try {
          resolve(null);
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      pdfPasswordWaiters.clear();
      for (const mirror of Array.from(collabMirrors.values())) mirror.dispose();
      collabMirrors.clear();
      for (const mirror of revertMirrors.values()) {
        try {
          mirror.stopPalette();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      revertMirrors.clear();
      historyMirrors.clear();
      for (const doc of pdfDocs.values()) {
        try {
          doc.close();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      pdfDocs.clear();
      for (const host of meshHosts.values()) {
        try {
          void host.dispose();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      meshHosts.clear();
      for (const entry of painterWorkers.values()) {
        try {
          for (const unsub of entry.unsubs) unsub();
          entry.surfaces.clear();
          entry.host.terminate();
        } catch {
          /* Best-effort teardown on worker exit. */
        }
      }
      painterWorkers.clear();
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
