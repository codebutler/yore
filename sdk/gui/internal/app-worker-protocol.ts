// The messages between an app's worker and the main thread (#1973, design
// docs/superpowers/specs/2026-10-26-native-apps-in-workers-design.md § 4).
//
// One channel per app worker, FIFO in each direction. Every message carries a
// monotonic `seq` from its sender; a reply names the `seq` it answers. The
// worker side is `RemoteRoot` (remote-root.ts): it posts the kernel's patch
// batches and renderer commands and answers reads from a mirror. The main
// side is `ShadowTree` (shadow-tree.ts): it keeps one shadow node per worker
// widget under the real window and relays the kernel's events back. The
// lifecycle and service calls around them are the app-worker runtime's
// (sdk/system/apps/internal/worker/).
//
// Values only: every payload here is structured-cloneable. Frame renderer
// commands that carry callables (a context handler, a drag clamp) do not
// cross; the window's user commands cross as values and run in the worker.

import type {
  ControlState,
  KeyValueSample,
  RenderCommand,
  RenderPatch,
  RenderResult,
  RenderSnapshot,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
  WidgetKind,
} from "../../platform/renderer/types.ts";
import type {
  WindowFrameCommand,
  WindowFrameEvent,
  WindowFrameProjectionState,
  WindowFrameRect,
} from "../../platform/renderer/window-frame-contract.ts";
import type { WindowKeyInfo } from "../widget-kernel.ts";
import type { QuickOpenItem } from "./widgets/quick-open.ts";
import type { CommandIndicator } from "../commands.ts";
import type { ToolbarLabels } from "../toolbar-item.ts";
import type { WorkerChromeIntent, WorkerToolbarState } from "./widgets/window.ts";
import type { DrawingFrameTiming, DrawingTarget } from "../../platform/drawing/thread.ts";
import type { CodeEditorHistory } from "../../platform/renderer/code-editor-contract.ts";
import type { LongLineLayout } from "../../platform/ui-environment.ts";
import type { EditingRequest } from "../../platform/renderer/editing-contract.ts";
import type { JsonValue } from "../../std/json-value.ts";
import type { HistoryLabel, HistoryTimeline } from "./history-timeline.ts";
import type { RichTextDeclaredPolicy } from "./rich-text-policy.ts";
import type { EditOperation } from "./widgets/widget.ts";

export interface MirroredMenu {
  readonly token: number;
  readonly text: string;
  readonly icon: string | null;
  readonly trailingIcon: string | null;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly indicator: "check" | "radio" | null;
  readonly hint: string | null;
  readonly separator: boolean;
  readonly header: boolean;
  readonly visible: boolean;
  readonly inPalette: boolean;
  readonly opens: boolean;
  readonly children: readonly MirroredMenu[];
}

export interface MirroredCommand {
  readonly id: string;
  readonly label: string;
  readonly icon: string | null;
  readonly group: string;
  readonly tooltip: string;
  readonly chords: readonly string[];
  readonly enabled: boolean;
  readonly checked: boolean | null;
  readonly indicator: CommandIndicator;
  readonly children: readonly MirroredCommand[];
  readonly menu: MirroredMenu | null;
}

export interface MirroredToolbarItem {
  readonly id: string;
  readonly label: string;
  readonly icon: string | null;
  readonly content: RenderSnapshot | null;
  readonly generations: readonly (readonly [WidgetId, number])[];
}

export interface MirroredPaletteSearch {
  readonly id: number;
  readonly prefix: string;
  readonly placeholder: string;
  readonly items: readonly QuickOpenItem[];
  readonly empty: string | null;
}

export interface WindowChromeMirror {
  readonly commands: readonly MirroredCommand[];
  readonly titleCommands: readonly string[];
  readonly toolbar: {
    readonly id: string;
    readonly defaults: readonly string[];
    readonly labels: ToolbarLabels;
  } | null;
  readonly toolbarVisible: boolean;
  readonly items: readonly MirroredToolbarItem[];
  readonly paletteSearches?: readonly MirroredPaletteSearch[];
}

/** Main's handle for one of the app's windows; the worker never holds the Window. */
export type WindowRef = number;

/** Optional timing envelope for one interactive input round. All clocks are
 * `wallMs()` and therefore comparable between the page and its worker. */
export interface InputRoundTrace {
  readonly round: number;
  readonly relayAt: number;
  readonly postedAt: number;
  readonly workerAt: number;
  readonly flushAt: number;
}

/** One relayed event with the route main captured for it. */
export interface RelayedEvent {
  readonly event: WidgetEvent;
  readonly route: readonly RouteEntry[];
  /** Main's ShadowTree deferred key-down hold id, awaiting a worker verdict. */
  readonly keyHoldId?: number;
}

/** One node on an event's route, root first: the worker's id and the
 *  attachment generation main mirrored for it (§ 3). */
export interface RouteEntry {
  readonly id: WidgetId;
  readonly generation: number;
}

/** A `children` patch as the worker posts it: the kernel's, plus the
 *  attachment generation of every node in the snapshots (the lifetime fence
 *  main stamps on the events it relays back). */
export interface ChildrenPatch {
  readonly type: "children";
  readonly id: WidgetId;
  /** An unchanged, still-attached node needs only its id. A newly attached
   * subtree carries a snapshot so detached edits are not lost. */
  readonly children: readonly (RenderSnapshot | { readonly id: WidgetId })[];
  readonly generations: readonly (readonly [WidgetId, number])[];
}

/** Dense disposal ids avoid thousands of separately cloned patch objects. */
export interface DisposeManyPatch {
  readonly type: "dispose-many";
  readonly ids: Float64Array;
}

export type WorkerPatch =
  | Exclude<RenderPatch, { type: "children" }>
  | ChildrenPatch
  | DisposeManyPatch;

/** The frame command types that cross; the rest carry callables and are
 *  declared policy main keeps (`on-context-menu`, `set-drag-clamp`,
 *  `set-snap-to-grid`) or main-only identity (`configure`, `set-owner`). */
export type RemoteFrameCommand = Extract<
  WindowFrameCommand,
  {
    type:
      | "set-title"
      | "set-geometry"
      | "set-body-size"
      | "read-frame"
      | "activate"
      | "move-to"
      | "detach"
      | "set-appearance"
      | "set-carried";
  }
>;

export interface FrameMirror {
  readonly state: Readonly<WindowFrameProjectionState>;
  readonly revision: number;
  readonly frame: WindowFrameRect | null;
}

/** Worker → main toolkit operation; renderer commands remain renderer-only. */
export type RemoteWidgetCommand =
  | RenderCommand
  | { readonly type: "text-user-edit"; readonly id: WidgetId }
  | { readonly type: "text-program-value"; readonly id: WidgetId; readonly value: string }
  | { readonly type: "editing"; readonly id: WidgetId; readonly request: EditingRequest }
  | { readonly type: "when-ready"; readonly id: WidgetId };

export type WorkerMessage =
  /** One `flush()` batch for one window's tree, in flush order. */
  | {
      readonly seq: number;
      readonly kind: "patches";
      readonly window: WindowRef;
      readonly batch: readonly WorkerPatch[];
      /** The last accepted-control revision the worker applied (§ 4.5). */
      readonly controlRevision: number;
      /** When it was posted, on the shared wall clock. */
      readonly sent: number;
      readonly trace?: InputRoundTrace;
      /** The input being handled when this batch was flushed. */
      readonly inputRound?: number;
    }
  /** A fire-and-forget renderer command (focus, scroll, clipboard…). */
  | {
      readonly seq: number;
      readonly kind: "command";
      readonly window: WindowRef;
      readonly command: RemoteWidgetCommand;
      /** Only for a synchronous worker `measure` / `measure-layout` read. */
      readonly sync?: SharedArrayBuffer;
    }
  /** A window frame command. */
  | {
      readonly seq: number;
      readonly kind: "frame";
      readonly window: WindowRef;
      readonly command: RemoteFrameCommand;
      /** Only for a synchronous worker `read-frame` read (Window.sizeToContent). */
      readonly sync?: SharedArrayBuffer;
    }
  /** The program revised its window's accepted state (`visible`…). */
  | {
      readonly seq: number;
      readonly kind: "frame-state";
      readonly window: WindowRef;
      readonly patch: Partial<WindowFrameProjectionState>;
    }
  /** The window's declared key chords (`cx.bindKeys`): main consumes a
   *  matching key synchronously, then relays it (§ 5.3). */
  | {
      readonly seq: number;
      readonly kind: "keymap";
      readonly window: WindowRef;
      readonly chords: readonly string[];
    }
  | {
      readonly seq: number;
      readonly kind: "window-chrome";
      readonly window: WindowRef;
      readonly mirror: WindowChromeMirror;
      readonly controlRevision: number;
    }
  | {
      readonly seq: number;
      readonly kind: "window-intent";
      readonly window: WindowRef;
      readonly intent: WorkerChromeIntent;
    }
  /** Declared synchronous verdict policies for a RichTextEditor (§ 5.1 / § 5.3). */
  | {
      readonly seq: number;
      readonly kind: "rich-text-policy";
      readonly window: WindowRef;
      readonly id: WidgetId;
      readonly policy: RichTextDeclaredPolicy;
    }
  /** Standard Edit operations offered by the focused worker widget subtree. */
  | {
      readonly seq: number;
      readonly kind: "edit-takers";
      readonly window: WindowRef;
      readonly focusedId: WidgetId | null;
      readonly operations: readonly EditOperation[];
      readonly claimsEditingKeys: boolean;
    }
  /** Answer a deferred key-down hold started by main's ShadowTree. */
  | {
      readonly seq: number;
      readonly kind: "key-hold-answer";
      readonly window: WindowRef;
      readonly holdId: number;
      readonly verdict: "prevent" | "default";
    }
  /** An answer to a main → worker `rpc` or `wren-service`. */
  | {
      readonly seq: number;
      readonly kind: "reply";
      readonly to: number;
      readonly result?: unknown;
      readonly error?: string;
      /** Optional error `code` (a `YoreError`'s, a `CancelError`'s `CANCELLED`)
       *  preserved across worker RPCs. */
      readonly errorCode?: string;
      /** The error's `name` when it is not a plain `Error` (`AbortError`). */
      readonly errorName?: string;
      /** The worker-side stack, kept on main's error for the log. */
      readonly errorStack?: string;
    }
  /** A service call that runs on main (vfs, apps, dialog…). */
  | {
      readonly seq: number;
      readonly kind: "call";
      readonly service: string;
      readonly method: string;
      readonly args: readonly unknown[];
    }
  /** The worker finished handling main's message `handled`; `ran` is when
   *  it started and finished, on the wall clock. Not a liveness signal. */
  | {
      readonly seq: number;
      readonly kind: "ack";
      readonly handled: number;
      readonly ran: readonly [number, number];
      /** Worker time in root.flush plus optional mailbox publication. */
      readonly flushMs?: number;
      readonly response?: WidgetEventResponse;
      /** A key was read after its `until` with its menu still open: the worker
       *  closed the menu instead of acting on it. */
      readonly late?: true;
    }
  /** The answer to a `ping`, sent from the message handler itself. */
  | { readonly seq: number; readonly kind: "pong"; readonly to: number }
  /** `init` finished: `create()` ran and these are the instance's methods. */
  | {
      readonly seq: number;
      readonly kind: "created";
      readonly to: number;
      readonly methods: readonly string[];
      /** Methods published on `instance.wrenService`, if any. */
      readonly wrenServiceMethods?: readonly string[];
    }
  /** Mount a floating overlay root (menu, popover, listbox, tooltip) on main. */
  | {
      readonly seq: number;
      readonly kind: "overlay-mount";
      readonly overlay: WindowRef;
      readonly rootKind: WidgetKind;
      readonly contentId: WidgetId;
    }
  /** Dispose a mounted floating overlay root on main. */
  | { readonly seq: number; readonly kind: "overlay-dispose"; readonly overlay: WindowRef }
  /** Grab or release main's transient keyboard lane while a worker overlay is open. */
  | {
      readonly seq: number;
      readonly kind: "keyboard-grab";
      readonly active: boolean;
      /** Keys main should consume and forward; omitted means the legacy nav set. */
      readonly keys?: readonly string[] | "all";
    }
  /** Retry a growable synchronous read with a larger SharedArrayBuffer. */
  | {
      readonly seq: number;
      readonly kind: "sync-read-retry";
      readonly retryId: number;
      readonly sync: SharedArrayBuffer;
    }
  /** Forward a worker bus signal emit to main's bus. */
  | {
      readonly seq: number;
      readonly kind: "bus-emit";
      readonly topic: string;
      readonly payload: unknown;
    }
  /** Forward a worker bus property update to main's bus. */
  | {
      readonly seq: number;
      readonly kind: "bus-set-property";
      readonly topic: string;
      readonly value: unknown;
    }
  /** Subscribe or unsubscribe from main's bus signals or properties. */
  | {
      readonly seq: number;
      readonly kind: "bus-sub";
      readonly kindOf: "signal" | "property";
      readonly topic: string;
      readonly active: boolean;
    }
  /** A program that did not come with Yore runs in the worker. */
  | { readonly seq: number; readonly kind: "stranger" }
  /** Synchronous VFS boolean query (`isWritablePath` / `isSharedPath` / `isEjectable`) answered via SAB. */
  | {
      readonly seq: number;
      readonly kind: "sync-vfs-bool";
      readonly method: "isWritablePath" | "isSharedPath" | "isEjectable";
      readonly path: string;
      readonly sync: SharedArrayBuffer;
    }
  /** Synchronous audio clock / analyser read (`now` / `spectrum` / `waveform`) answered via SAB. */
  | {
      readonly seq: number;
      readonly kind: "sync-audio";
      readonly method: "now" | "spectrum" | "waveform";
      readonly sync: SharedArrayBuffer;
    }
  /** Claim a main-thread renderer DrawingTarget for a nested worker (e.g. Wren VM). */
  | {
      readonly seq: number;
      readonly kind: "claim-drawing-target";
      readonly claimId: number;
      readonly window: WindowRef;
      readonly id: WidgetId;
      readonly width: number;
      readonly height: number;
    }
  /** Opt-in debug log line forwarded to main's console when a debug flag is enabled. */
  | {
      readonly seq: number;
      readonly kind: "debug-log";
      readonly prefix: string;
      readonly values: readonly string[];
    }
  /** Reply to a main → worker `document-callback` request. */
  | {
      readonly seq: number;
      readonly kind: "document-callback-reply";
      readonly requestId: number;
      readonly result?: unknown;
      readonly error?: string;
      readonly errorCode?: string;
    }
  /** The worker failed outside any request (an import error, an unhandled
   *  rejection in a handler). */
  | { readonly seq: number; readonly kind: "fault"; readonly message: string };

export interface WorkerAppVerbArgMeta {
  readonly type?: string;
}

export interface WorkerAppVerbMeta {
  readonly description?: string;
  readonly args?: Readonly<Record<string, WorkerAppVerbArgMeta>>;
  readonly returns?: WorkerAppVerbArgMeta;
}

/** Safe read-only app metadata mirrored into a worker for `APPS` / `catalog.list()`. */
export interface WorkerAppMeta {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly category?: string;
  readonly icon?: string;
  readonly description?: string;
  readonly help?: string;
  readonly scheme?: string;
  readonly schemes?: readonly string[];
  readonly installedPath?: string;
  readonly scriptClass?: string;
  readonly mailKinds?: readonly string[];
  readonly verbs?: Readonly<Record<string, WorkerAppVerbMeta>>;
  readonly events?: Readonly<Record<string, unknown>>;
  readonly dynamic: boolean;
  readonly shipped?: boolean;
}

/** Serializable recovery hint on a document exporter. */
export type WorkerDocumentRecovery =
  | { readonly format: string; readonly full: true }
  | { readonly format: string; readonly full: false; readonly loses: string };

/** Serializable exporter metadata on a `DocumentCfg` crossing to main. */
export interface WorkerDocumentExporterCfg {
  readonly formats: readonly string[];
  readonly buildId: number;
  readonly recovery?: WorkerDocumentRecovery;
}

/** Serializable template metadata on a `DocumentCfg` crossing to main. */
export interface WorkerDocumentTemplateCfg {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly icon: string;
  readonly draftBodyId?: number;
}

/** Serializable source metadata on a `DocumentCfg` crossing to main. */
export interface WorkerDocumentSourceCfg {
  readonly id: string;
  readonly label: string;
  readonly listId: number;
}

/** Serializable `DocumentCfg` subset that can cross to main. */
export interface WorkerDocumentCfg {
  readonly app: string;
  readonly appLabel: string;
  readonly draftsFolder?: string;
  readonly type?: string;
  readonly fileIcon?: string;
  readonly folderIcon?: string;
  readonly canCreate?: boolean;
  readonly fileAccept?: string;
  readonly startFolder?: string;
  readonly draftBody?: unknown;
  readonly templates?: readonly WorkerDocumentTemplateCfg[];
  readonly sources?: readonly WorkerDocumentSourceCfg[];
  readonly helpId?: number;
  readonly saveId?: number;
  readonly beforeCloseId?: number;
  readonly exporter?: WorkerDocumentExporterCfg;
  readonly openId: number;
}

/** Serializable snapshot of a worker window's `WindowHistory` state. */
export interface WorkerWindowHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly hasTimeline: boolean;
  readonly timeline?: HistoryTimeline;
  readonly hasJumpTo: boolean;
  readonly hasRecord: boolean;
}

/** Main → worker document/window-policy callback payload. */
export type WorkerDocumentCallback =
  | {
      readonly type: "save";
      readonly callbackId: number;
      readonly window: WindowRef;
    }
  | {
      readonly type: "before-close";
      readonly callbackId: number;
      readonly window: WindowRef;
      readonly discards: boolean;
    }
  | {
      readonly type: "export-build";
      readonly callbackId: number;
      readonly window: WindowRef;
      readonly format: string;
    }
  | {
      readonly type: "history-action";
      readonly window: WindowRef;
      readonly action: "undo" | "redo" | "jumpTo" | "record";
      readonly position?: number;
      readonly label?: HistoryLabel;
    }
  | {
      readonly type: "revert-action";
      readonly window: WindowRef;
      readonly action: "enabled" | "flush" | "apply";
    }
  | {
      readonly type: "history-host-show";
      readonly window: WindowRef;
    }
  | {
      readonly type: "template-draft-body";
      readonly callbackId: number;
    }
  | {
      readonly type: "source-list";
      readonly callbackId: number;
    }
  | {
      readonly type: "document-help";
      readonly callbackId: number;
    }
  | {
      readonly type: "document-open";
      readonly openId: number;
      readonly path: string;
    };

/** Mirrored CodeEditor undo/redo history snapshot pushed from main. */
export interface WorkerCodeEditorHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly history: CodeEditorHistory;
}

/** Mirrored desktop viewport dimensions for floating overlay placement. */
export interface WorkerViewport {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

/** Mirrored desktop work area (viewport minus taskbar struts) for popovers and layout. */
export interface WorkerWorkArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Mirrored screensaver config + active flag for synchronous reads in workers. */
export interface WorkerScreensaverState {
  readonly config: {
    readonly timeoutSec: number | null;
    readonly enabled: Readonly<Record<string, boolean>>;
    readonly locks: boolean;
  };
  readonly active: boolean;
}

/** Mirrored virtual-network config + status snapshot for synchronous reads in workers. */
export interface WorkerVnetState {
  readonly config: unknown;
  readonly status: unknown;
}

/** Mirrored active Remote Desktop session metadata. */
export interface WorkerRemoteDesktopSession {
  readonly sid: string;
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly control: boolean;
}

/** Mirrored Remote Desktop host availability + active sessions + control flag. */
export interface WorkerRemoteDesktopState {
  readonly availability: string;
  readonly remoteControlActive: boolean;
  readonly sessions: readonly WorkerRemoteDesktopSession[];
}

/** Mirrored net-web request log entry. */
export interface WorkerWebRequestLogEntry {
  readonly time: number;
  readonly peer: string;
  readonly kind: string;
  readonly path: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly ms: number;
}

/** Mirrored net-web request log snapshot + lifetime counters. */
export interface WorkerWebRequestLogSnapshot {
  readonly log: readonly WorkerWebRequestLogEntry[];
  readonly stats: {
    readonly total: number;
    readonly last: WorkerWebRequestLogEntry | null;
    readonly peerCount: number;
  };
}

/** What a peer of a room has proven to the page: whose computer it is. */
export interface WorkerPeerStanding {
  readonly standing: "waiting" | "proven" | "old" | "failed";
  readonly key: string | null;
  /** Which connection it is, or null when there is none to rely on. */
  readonly link: number | null;
}

/** Mirrored public user identity for synchronous `currentIdentity()` reads in workers. */
export interface WorkerPublicIdentity {
  readonly pubkey: string;
  readonly screenName: string | null;
  readonly profile: string;
  /** The user's My Card (system/identity ContactCard's fields). */
  readonly card: {
    readonly name: string;
    readonly phone: string;
    readonly email: string;
    readonly address: string;
    readonly website: string;
    readonly note: string;
  };
}

/** Mirrored known Mail peer entry for synchronous `mail.peers()` reads in workers. */
export interface WorkerMailPeer {
  readonly pubkey: string;
  readonly screenName: string;
  readonly lastSeen: number;
}

/** The page state an app reads synchronously that the worker cannot (§ 4.2). */
export interface InitEnvironment {
  readonly mobile: boolean;
  readonly touch: boolean;
  readonly shortcutPlatform: "mac" | "other";
  readonly browserTab: boolean;
  readonly siteRoot: string;
  readonly pageSearch: string;
  readonly pageOrigin: string;
  readonly pageHref: string;
  /** The web address of this desktop (`portableLinkBase()`), or null where
   *  main has none bound. */
  readonly linkBase: string | null;
  readonly automated: boolean;
  readonly colorScheme: "light" | "dark";
  readonly reducedMotion: boolean;
  readonly effectsAvailable: boolean;
  /** Main's `UiEnvironmentServices.longLines`: an app may ask before its first
   *  window. */
  readonly longLines: LongLineLayout;
  readonly nativeWebContent?: boolean;
  readonly viewport: WorkerViewport;
  readonly workArea: WorkerWorkArea | null;
  /** Safe read-only app catalog metadata (no loaders or mutable manifest refs). */
  readonly appsCatalog: readonly WorkerAppMeta[];
  /** App ids eligible as screen savers. */
  readonly eligibleSavers: readonly string[];
  /** Current screensaver config and active status. */
  readonly screensaver: WorkerScreensaverState;
  /** Initial snapshot of cloneable main-thread system bus properties. */
  readonly busProperties: Readonly<Record<string, unknown>>;
  /** Current YoreNet open signaling relay count. */
  readonly yorenetRelayCount: number;
  /** Current Remote Desktop host availability, control lock, and active sessions. */
  readonly remoteDesktop: WorkerRemoteDesktopState;
  /** Optional virtual network config + status snapshot (desktop hosts). */
  readonly vnet?: WorkerVnetState;
  /** Optional net-web request log snapshot (desktop hosts). */
  readonly webRequestLog?: WorkerWebRequestLogSnapshot;
  /** Current loaded public identity, if already initialized on main. */
  readonly identity?: WorkerPublicIdentity | null;
  /** Current known mail peers snapshot, for synchronous `mail.peers()`. */
  readonly mailPeers?: readonly WorkerMailPeer[];
  /** Whether the main host has bound a SpeechAudio playback backend. */
  readonly speechAudio: boolean;
  /** Whether the main host has bound a PDF engine (`pdfEngine()`). */
  readonly hasPdfEngine: boolean;
  /** Whether the main host can spawn canvas painter workers. */
  readonly hasPainterWorkers: boolean;
  /** Whether the main host has bound a 3D mesh worker host. */
  readonly hasMeshHost: boolean;
  /** Whether main's page uses the Blob module-worker shim (SW-controlled Chromium). */
  readonly useBlobModuleWorkerShim?: boolean;
  /** Whether the main host has audio playback available for `audio.beep` / `audio.tone`. */
  readonly hasAudio?: boolean;
  /** Whether the main host has bound a CanvasImageHost (`measureImage`). */
  readonly hasCanvasImageHost?: boolean;
  /** Optional bootstrap module URL that binds the full Wren generated bindings in workers. */
  readonly wrenBootstrapUrl?: string;
  /** A snapshot of the desktop's local storage, for synchronous reads. */
  readonly storage: readonly (readonly [string, string])[];
  /** The method names of the process VFS, for the files proxy. */
  readonly vfsMethods: readonly string[];
  /** The page filesystem's named folders (each FolderName → its path, or
   *  null where it has none), so `files.folder` answers synchronously. */
  readonly folders: Readonly<Record<string, string | null>>;
  /** The folder app data folders are in (`appDataFolder(id)` is
   *  `<root>/<id>`); null when the page's filesystem keeps none. */
  readonly appDataRoot: string | null;
}

export type MainMessage =
  | {
      readonly seq: number;
      readonly kind: "init";
      readonly app: string;
      readonly entry: string;
      readonly environment: InitEnvironment;
    }
  | { readonly seq: number; readonly kind: "frame-mailbox"; readonly buffer: SharedArrayBuffer }
  /** The immutable widget events main dispatched in one task, each ONCE per
   *  kernel dispatch with the route main captured (root → target); the worker
   *  propagates each (§ 2.2), then flushes once. A task's events travel
   *  together: a viewport's hundreds of visibility entries would otherwise be
   *  as many flushes, patch batches and acks. */
  | {
      readonly seq: number;
      readonly kind: "events";
      readonly window: WindowRef;
      readonly events: readonly RelayedEvent[];
      readonly trace?: Pick<InputRoundTrace, "relayAt" | "postedAt">;
    }
  /** A key the window led, as the Window's own `onKey` hears it. */
  | {
      readonly seq: number;
      readonly kind: "window-key";
      readonly window: WindowRef;
      readonly sample: WindowKeyInfo;
    }
  | {
      readonly seq: number;
      readonly kind: "toolbar-state";
      readonly window: WindowRef;
      readonly state: WorkerToolbarState;
    }
  | {
      readonly seq: number;
      readonly kind: "run-command";
      readonly window: WindowRef;
      readonly path: readonly string[];
    }
  | {
      readonly seq: number;
      readonly kind: "menu-open" | "menu-pick";
      readonly window: WindowRef;
      readonly token: number;
    }
  | {
      readonly seq: number;
      readonly kind: "palette-search-needed";
      readonly window: WindowRef;
      readonly searchId: number;
    }
  | {
      readonly seq: number;
      readonly kind: "palette-search-pick";
      readonly window: WindowRef;
      readonly searchId: number;
      readonly itemId: string;
    }
  /** Accepted control state, from main's controllers, before any event it
   *  caused (§ 4.5). */
  | {
      readonly seq: number;
      readonly kind: "control";
      readonly window: WindowRef;
      readonly revision: number;
      readonly changes: readonly {
        readonly id: WidgetId;
        readonly control: Partial<ControlState>;
      }[];
    }
  /** Event-loop liveness probe (§ 7.5). */
  | { readonly seq: number; readonly kind: "ping" }
  /** The app's window roster and its frontmost window, for the worker's
   *  mirrored `windows()` / `frontmost()` (§ 6.1). */
  | {
      readonly seq: number;
      readonly kind: "windows";
      readonly windows: readonly WindowRef[];
      readonly frontmost: WindowRef | null;
    }
  /** The frame's accepted state changed (activation, minimize, geometry…). */
  | {
      readonly seq: number;
      readonly kind: "frame-state";
      readonly window: WindowRef;
      readonly mirror: FrameMirror;
    }
  /** A frame event (geometry settled, a gesture). */
  | {
      readonly seq: number;
      readonly kind: "frame-event";
      readonly window: WindowRef;
      readonly event: WindowFrameEvent;
    }
  /** The window's × was pressed and the manifest asked to hear it. */
  | { readonly seq: number; readonly kind: "window-close"; readonly window: WindowRef }
  /** A before-close subscription fired. */
  | { readonly seq: number; readonly kind: "before-close"; readonly window: WindowRef }
  /** The answer to a read command. */
  | {
      readonly seq: number;
      readonly kind: "result";
      readonly to: number;
      readonly result: RenderResult;
    }
  /** Settled outcome of an async RichTextEditor task command. */
  | {
      readonly seq: number;
      readonly kind: "rich-text-task-result";
      readonly to: number;
      readonly ok: true;
      readonly value: unknown;
    }
  | {
      readonly seq: number;
      readonly kind: "rich-text-task-result";
      readonly to: number;
      readonly ok: false;
      readonly error: string;
    }
  /** Focused widget inside a window, mirrored from main's focus scope. */
  | {
      readonly seq: number;
      readonly kind: "focus-owner";
      readonly window: WindowRef;
      readonly id: WidgetId | null;
    }
  /** Main applied the worker's `patches` message `handled`. */
  | {
      readonly seq: number;
      readonly kind: "ack";
      readonly handled: number;
      readonly applied: number;
    }
  /** A lifecycle or intent RPC: show, hide, onQuit, openFile, openUrl, a verb. */
  | {
      readonly seq: number;
      readonly kind: "rpc";
      readonly method: string;
      readonly args: readonly unknown[];
    }
  /** Desktop viewport dimensions changed, or the app's first window mounted
   *  (sent before its mount is answered: until then no environment is known). */
  | {
      readonly seq: number;
      readonly kind: "viewport";
      readonly viewport: WorkerViewport;
      readonly workArea: WorkerWorkArea | null;
      /** Main's `UiEnvironmentServices.selfPacedCanvases`. */
      readonly selfPacedCanvases: boolean;
    }
  /** Desktop appearance preferences (color scheme / reduced motion) changed. */
  | {
      readonly seq: number;
      readonly kind: "preferences";
      readonly colorScheme: "light" | "dark";
      readonly reducedMotion: boolean;
    }
  /** A key routed to the worker's active transient keyboard grab (open menu/popover). */
  | {
      readonly seq: number;
      readonly kind: "keyboard-event";
      readonly sample: KeyValueSample;
      /** When the key is too old to act on (`wallMs`): main is about to close
       *  the menu it was for. */
      readonly until?: number;
    }
  /** Main closed the worker's menus itself: the worker closes its own. */
  | { readonly seq: number; readonly kind: "close-menus" }
  /** Lifecycle event from a main-thread speech audio playback owned by this worker. */
  | {
      readonly seq: number;
      readonly kind: "speech-event";
      readonly handle: number;
      readonly event: "ended" | "error";
      readonly error?: string;
    }
  /** Lifecycle or app message from a main-thread canvas painter worker. */
  | {
      readonly seq: number;
      readonly kind: "painter-event";
      readonly hostId: number;
      readonly event: "message" | "error" | "idle" | "committed";
      readonly surfaceId?: number;
      readonly data?: JsonValue;
      readonly message?: string;
      readonly timing?: DrawingFrameTiming;
    }
  /** Failure report from a main-thread 3D mesh worker host. */
  | {
      readonly seq: number;
      readonly kind: "mesh-event";
      readonly meshId: number;
      readonly event: "failed";
      readonly message: string;
    }
  /** Password prompt callback from a main-thread PDF document open. */
  | {
      readonly seq: number;
      readonly kind: "pdf-password";
      readonly requestId: number;
      readonly retry: boolean;
    }
  /** Forwarded VFS file-watch change event. */
  | {
      readonly seq: number;
      readonly kind: "vfs-watch-event";
      readonly watchId: number;
      readonly event: unknown;
    }
  /** Main-thread document chrome/dialog asked the worker to open a document path. */
  | {
      readonly seq: number;
      readonly kind: "document-open";
      readonly openId: number;
      readonly path: string;
    }
  /** Updated screensaver config/active state pushed before show or on change. */
  | {
      readonly seq: number;
      readonly kind: "screensaver-state";
      readonly state: WorkerScreensaverState;
    }
  /** Forwarded main-thread system bus signal. */
  | {
      readonly seq: number;
      readonly kind: "bus-signal";
      readonly topic: string;
      readonly payload: unknown;
    }
  /** Forwarded main-thread system bus property update. */
  | {
      readonly seq: number;
      readonly kind: "bus-property";
      readonly topic: string;
      readonly value: unknown;
    }
  /** Mirrored main-thread localStorage mutation (or full snapshot when key is null). */
  | {
      readonly seq: number;
      readonly kind: "storage-change";
      readonly key: string | null;
      readonly value: string | null;
      readonly entries?: readonly (readonly [string, string])[];
    }
  /** Updated virtual-network config + status snapshot. */
  | { readonly seq: number; readonly kind: "vnet-state"; readonly state: WorkerVnetState }
  /** Updated YoreNet relay count mirror. */
  | { readonly seq: number; readonly kind: "yorenet-state"; readonly relayCount: number }
  /** Updated Remote Desktop host availability / control lock / sessions mirror. */
  | {
      readonly seq: number;
      readonly kind: "remote-desktop-state";
      readonly state: WorkerRemoteDesktopState;
    }
  /** Updated net-web request log snapshot or entry event. */
  | {
      readonly seq: number;
      readonly kind: "web-request-log";
      readonly snapshot: WorkerWebRequestLogSnapshot;
      readonly entry: WorkerWebRequestLogEntry | null;
      readonly notify: boolean;
    }
  /** Host page lifecycle event forwarded to worker `LifecycleHost`. */
  | {
      readonly seq: number;
      readonly kind: "lifecycle-event";
      readonly event: "page-hide" | "visibility-change";
      readonly hidden?: boolean;
    }
  /** Action button clicked on a worker-owned desktop notification toast. */
  | {
      readonly seq: number;
      readonly kind: "notify-action";
      readonly id: number;
      readonly label: string;
    }
  /** Click or context-menu event on a worker-owned system tray icon. */
  | {
      readonly seq: number;
      readonly kind: "tray-event";
      readonly id: string;
      readonly event: "click" | "context-menu";
      readonly sample: unknown;
    }
  /** Updated public user identity mirror. */
  | {
      readonly seq: number;
      readonly kind: "identity";
      readonly identity: WorkerPublicIdentity | null;
    }
  /** Updated known mail peers mirror. */
  | {
      readonly seq: number;
      readonly kind: "mail-peers";
      readonly peers: readonly WorkerMailPeer[];
    }
  /** Peer join/leave event for a worker-proxied YoreNet room. */
  | {
      readonly seq: number;
      readonly kind: "room-event";
      readonly roomId: number;
      readonly event: "join" | "leave";
      readonly peerId: string;
    }
  /** What a peer of a worker-proxied YoreNet room has proven to the page now. */
  | {
      readonly seq: number;
      readonly kind: "room-proof";
      readonly roomId: number;
      readonly peerId: string;
      readonly proof: WorkerPeerStanding;
    }
  /** Incoming message on a worker-proxied YoreNet room channel. */
  | {
      readonly seq: number;
      readonly kind: "room-message";
      readonly roomId: number;
      readonly channel: string;
      readonly binary: boolean;
      readonly from: string;
      readonly data?: unknown;
      readonly meta?: unknown;
    }
  /** Main asked a preview-owning worker to render a custom-kind mail preview. */
  | {
      readonly seq: number;
      readonly kind: "mail-preview-mount";
      readonly ref: WindowRef;
      readonly previewKind: string;
      readonly envelope: unknown;
    }
  /** Main tore down a previously mounted custom-kind mail preview. */
  | {
      readonly seq: number;
      readonly kind: "mail-preview-unmount";
      readonly ref: WindowRef;
    }
  /** Mirrored CodeEditor undo/redo history updated on main. */
  | {
      readonly seq: number;
      readonly kind: "code-editor-history";
      readonly window: WindowRef;
      readonly id: WidgetId;
      readonly state: WorkerCodeEditorHistoryState;
    }
  /** Main-thread document chrome invoked a worker callback and awaits a reply. */
  | {
      readonly seq: number;
      readonly kind: "document-callback";
      readonly requestId: number;
      readonly callback: WorkerDocumentCallback;
    }
  /** Local edit update from a main-side mirrored CodeEditor collaboration Y.Doc. */
  | {
      readonly seq: number;
      readonly kind: "code-editor-collab-update";
      readonly id: string;
      readonly update: Uint8Array;
    }
  /** Local cursor/selection update published by main's CodeEditor collaboration. */
  | {
      readonly seq: number;
      readonly kind: "code-editor-collab-awareness";
      readonly id: string;
      readonly cursor: unknown;
      readonly yoreSelections: unknown;
    }
  /** A main-side window was disposed; the worker disposes its mirror window. */
  | {
      readonly seq: number;
      readonly kind: "window-disposed";
      readonly window: WindowRef;
    }
  /** Invoke a method published on the app instance's `wrenService`. */
  | {
      readonly seq: number;
      readonly kind: "wren-service";
      readonly method: string;
      readonly args: readonly unknown[];
    }
  /** What a widget is, in the app's own words (`widget-path.ts`): main's
   *  stand-in for it knows its kind and state, never its class. Answered by a
   *  `reply` with `WidgetStep[]`, or null when the widget is gone. */
  | {
      readonly seq: number;
      readonly kind: "describe-widget";
      readonly window: WindowRef;
      readonly id: WidgetId;
    }
  /** Abort a previously forwarded `AbortSignal` on an in-flight RPC. */
  | {
      readonly seq: number;
      readonly kind: "rpc-abort";
      readonly abortId: number;
    }
  /** The answer to a service call. */
  | {
      readonly seq: number;
      readonly kind: "reply";
      readonly to: number;
      readonly result?: unknown;
      readonly error?: string;
      /** The error's `code`, when it has one (`EEXIST`). */
      readonly errorCode?: string;
    }
  /** Main's answer to a worker `claim-drawing-target` request (concrete host adapter attaches native transferables). */
  | {
      readonly seq: number;
      readonly kind: "drawing-target-claimed";
      readonly claimId: number;
      readonly ok: true;
      readonly target: DrawingTarget;
    }
  | {
      readonly seq: number;
      readonly kind: "drawing-target-claimed";
      readonly claimId: number;
      readonly ok: false;
      readonly error: string;
    };

/** A message as a sender builds it: the runtime stamps `seq`. */
export type Unsequenced<T> = T extends unknown ? Omit<T, "seq"> : never;

/** Milliseconds on a clock the page and its workers share. */
export function wallMs(): number {
  return performance.timeOrigin + performance.now();
}

/** The persistent flag that turns on the `[apps-worker]` trace, both threads. */
export const APP_WORKER_DEBUG = "yore.apps.workerDebug";
/** Adds in-page input stage marks without the per-message console trace. */
export const APP_WORKER_TRACE_DEBUG = "yore.apps.workerTraceDebug";
