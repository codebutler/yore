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
  RenderCommand,
  RenderPatch,
  RenderResult,
  RenderSnapshot,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
} from "../../platform/renderer/types.ts";
import type {
  WindowFrameCommand,
  WindowFrameEvent,
  WindowFrameProjectionState,
  WindowFrameRect,
} from "../../platform/renderer/window-frame-contract.ts";
import type { WindowKeyInfo } from "../widget-kernel.ts";
import type { CommandIndicator } from "../commands.ts";
import type { ToolbarLabels } from "../toolbar-item.ts";
import type { WorkerChromeIntent, WorkerToolbarState } from "./widgets/window.ts";

export interface MirroredMenu {
  readonly token: number;
  readonly text: string;
  readonly icon: string | null;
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
}

/** Main's handle for one of the app's windows; the worker never holds the Window. */
export type WindowRef = number;

/** Optional timing envelope for one interactive input round. All clocks are
 * `wallMs()` and therefore comparable between the page and its worker. */
export interface InputRoundTrace {
  readonly round: number;
  readonly relayAt: number;
  readonly postedAt: number;
  /** Debug-only: the relayed events that shared this input round. */
  readonly relayedEvents?: readonly {
    type: WidgetEvent["type"];
    at: number;
  }[];
  readonly workerAt: number;
  readonly workerPreviousTask?: { kind: string; seq: number; endedAt: number };
  readonly eventRuns?: readonly { type: WidgetEvent["type"]; start: number; end: number }[];
  readonly handlerDoneAt?: number;
  readonly flushStartedAt?: number;
  readonly flushAt: number;
}

/** One relayed event with the route main captured for it. */
export interface RelayedEvent {
  readonly event: WidgetEvent;
  readonly route: readonly RouteEntry[];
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
  | { readonly type: "text-program-value"; readonly id: WidgetId; readonly value: string };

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
    }
  /** The program revised its window's accepted state (`setVisibility`…). */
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
  /** An answer to a main → worker `rpc`. */
  | {
      readonly seq: number;
      readonly kind: "reply";
      readonly to: number;
      readonly result?: unknown;
      readonly error?: string;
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
      /** Debug-only handler timing, including patches posted inside the handler. */
      readonly trace?: Pick<InputRoundTrace, "eventRuns" | "handlerDoneAt" | "flushStartedAt">;
      readonly response?: WidgetEventResponse;
    }
  /** The answer to a `ping`, sent from the message handler itself. */
  | { readonly seq: number; readonly kind: "pong"; readonly to: number }
  /** `init` finished: `create()` ran and these are the instance's methods. */
  | {
      readonly seq: number;
      readonly kind: "created";
      readonly to: number;
      readonly methods: readonly string[];
    }
  /** The worker failed outside any request (an import error, an unhandled
   *  rejection in a handler). */
  | { readonly seq: number; readonly kind: "fault"; readonly message: string };

/** The page state an app reads synchronously that the worker cannot (§ 4.2). */
export interface InitEnvironment {
  readonly mobile: boolean;
  readonly touch: boolean;
  readonly shortcutPlatform: "mac" | "other";
  readonly siteRoot: string;
  /** A snapshot of the desktop's local storage, for synchronous reads. */
  readonly storage: readonly (readonly [string, string])[];
  /** The method names of the process VFS, for the files proxy. */
  readonly vfsMethods: readonly string[];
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
      readonly trace?: Pick<InputRoundTrace, "relayAt" | "postedAt" | "relayedEvents">;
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
  /** The answer to a service call. */
  | {
      readonly seq: number;
      readonly kind: "reply";
      readonly to: number;
      readonly result?: unknown;
      readonly error?: string;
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
