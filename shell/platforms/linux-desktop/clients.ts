// Linux programs' windows on the desktop: each toplevel of the Wayland server
// is a window of Yore's window system, and each popup a surface over them.
// What a program asks (to move, to maximize, to come forward) the window
// system does, and what the user does to the window the program is told.
//
// Who draws a window's frame is the protocol's state alone: a program that
// says it draws its own (Yore's apps do, and GTK's) gets none from here, and
// every other one gets Yore's.
import type { ScreenHolder } from "../../../sdk/platform/screen-holders.ts";
import { screenOf, screens } from "../../../sdk/platform/screens.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  hideFromTaskbar,
  clientDrawsDecorations,
} from "../../../sdk/platform/vendors/wayland/map-policy.ts";
import {
  computeResizeGeometry,
  RESIZE_BOTTOM,
  RESIZE_LEFT,
  RESIZE_RIGHT,
  RESIZE_TOP,
} from "../../../sdk/platform/vendors/wayland/resize.ts";
import {
  applyWaylandBodySize,
  shellResizedBody,
  type WaylandReframeRecord,
} from "../../../sdk/platform/vendors/wayland/window-body-size.ts";
import type {
  WaylandCursor,
  WaylandKeySample,
  WaylandPointerSample,
  WaylandPopupView,
  WaylandRect,
  WaylandSheet,
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../sdk/platform/vendors/wayland/contract.ts";
import type {
  CaptureRequest,
  LayerRequest,
  WaylandServer,
  WaylandServerEvent,
  WaylandSize,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import type {
  ClientDecoration,
  WindowInputMargins,
} from "../../../sdk/platform/renderer/window-frame-contract.ts";
import type { CoveredSide, WindowGroupPlace } from "../../../sdk/platform/window-group.ts";
import type { ClientSurfaces } from "../../../sdk/platform/native/linux/wayland/surfaces.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import type { WindowResizeEdge } from "../../../sdk/platform/renderer/window-resize.ts";
import { fitWindowToWorkArea } from "../../../sdk/system/windows/internal/window-placement.ts";
import { FramePace } from "./pace.ts";
import type { OpenWindow } from "./session-end.ts";
import { resizeMeter, type ResizeMeter } from "./resize-meter.ts";
import { arrangeLayers, commonOf, holds, LAYER_Z, sizeOf, type Edge } from "./layers.ts";

/** How long a size the desktop gave a window must hold before its program is
 *  told it is the one, and how long the program's answer must before its
 *  window takes it. */
const RESIZE_SETTLE_MS = 120;
/** How long a program has to give what a closed window had to another. */
const LEFT_OVER_MS = 1000;
/** A window asked to close that is used, and still there after this long, was
 *  kept ("Save?", Cancel). */
const KEPT_MS = 2000;
/** How long after the user closed a program's window its next one is still what
 *  they wait for. */
const NEXT_WINDOW_MS = 5000;

type PointerButton = Parameters<WaylandServer["button"]>[0];
/** A mouse may have more, which no program is told of. */
const isButton = (button: number): button is PointerButton => button >= 0 && button <= 4;

/** A key as its event tells it. */
export interface KeyStroke {
  readonly evdev: number;
  readonly down: boolean;
  /** It is held on. */
  readonly repeat: boolean;
  /** When, on the clock of every event. */
  readonly time: number;
  /** What it types on the keyboard of a visitor, which may be another than the
   *  one here; "" for a key that types nothing, and for one here. */
  readonly sign?: string;
}

/** `YORE_RESIZE_DEBUG=1`: how each resize went, in the desktop's log. */
const METERED = !!process.env["YORE_RESIZE_DEBUG"];
/** Logical pixels a wheel's click scrolls, as the desktop counts them. */
const WHEEL_CLICK = 16;

/** What a program may ask of its window right after its first picture, while
 *  the desktop still makes the window. */
const ASKED_OF_A_WINDOW: ReadonlySet<WaylandServerEvent["type"]> = new Set([
  "focus-requested",
  "maximize",
  "fullscreen",
  "minimize",
  "zoned",
]);

const NOT_OF_A_SHEET: ReadonlySet<WaylandServerEvent["type"]> = new Set([
  "maximize",
  "fullscreen",
  "minimize",
  "move",
  "window-menu",
  "zoned",
]);

/** How tall the titlebar a Yore app draws is: the desktop's own. */
const YORE_TITLEBAR = 20;

export interface ClientIdentity {
  /** The desktop's id for the app whose window it is. */
  readonly app: string;
  /** What the app is called, for a window that says no title. */
  readonly label: string;
  /** What its windows are called, whatever they say themselves. */
  readonly title?: string;
  /** A glyph of its own, for a program that is not one of the installed. */
  readonly icon?: string;
  /** No program here goes by what the window says it is. */
  readonly unknown?: true;
}

export interface LinuxClientsOptions {
  readonly server: WaylandServer;
  readonly surfaces: Pick<ClientSurfaces, "claim" | "drawn">;
  readonly host: WaylandWindowHost;
  /** The whole display, the taskbar's part included. */
  display(): WaylandSize;
  /** The screen the taskbar is on. */
  screen(): WaylandRect;
  /** What the taskbar, and what `reserve` keeps, leave of it, or of the
   *  screen that `at` is on. */
  free(at?: WaylandRect): WaylandRect;
  /** Whether the user is on the bare desktop: no window is active, and
   *  nothing is typed into. */
  bare(): boolean;
  /** Whether the active window covers the whole screen the taskbar is on. */
  readonly covers?: (on: boolean) => void;
  /** Whether what a program put outside any window, or a menu of that, lies
   *  over the taskbar. */
  readonly overlays?: (on: boolean) => void;
  /** Whether something of the desktop's is over every window: the lock screen
   *  or a saver. No program gets the pointer then. */
  shut(): boolean;
  /** A program has the pointer: it stays where it is, or in a part of the
   *  desktop; null: it is free. */
  holdPointer(hold: "locked" | WaylandRect | null): void;
  /** The least time between two pictures of a wallpaper or saver, in ms: more
   *  than a frame where drawing is dear (0: every frame). */
  readonly pictureMs?: () => number;
  /** Keeps room at an edge of that screen, for a panel. */
  reserve(edge: Edge, size: number): () => void;
  /** The app a window with `appId`, of process `pid`, is one of. */
  identify(appId: string, pid: number): ClientIdentity;
  /** How long ago process `pid` started, in ms; null when nobody knows. */
  processAge?(pid: number): number | null;
  /** The start of a program that still waits for its window, and when it was
   *  asked for: `app`'s, or, when that is null, the only one there is. */
  starting?(
    app: string | null,
  ): { readonly id: string; readonly label: string; readonly at: number } | null;
  /** Files a program dragged are let go on the desktop. What it answers hears
   *  which, once that is known (none: nothing came of it); `own` when they are a
   *  Yore app's. */
  drop?(at: {
    readonly x: number;
    readonly y: number;
  }): (paths: readonly string[], own: boolean) => void;
  /** A program copied something, or (null) left with what it had copied. */
  copied?(types: readonly string[] | null): void;
  /** A program wants a picture of the screen (`server.captured`). */
  capture?(request: CaptureRequest & { readonly id: number }): void;
  /** The titlebar's menu, asked for by a program that draws its own. */
  windowMenu?(win: WaylandWindow, at: { readonly x: number; readonly y: number }): void;
}

interface Toplevel extends WaylandReframeRecord<WaylandWindow> {
  readonly id: number;
  readonly pid: number;
  title: string;
  appId: string;
  /** The desktop's id for the app it is of, once it has a window. */
  app?: string;
  /** The window it said it belongs to; 0: to none. `ownerOf` is the one that
   *  is there. */
  parent: number;
  /** The window it was made to belong to. */
  owner?: WaylandWindow | null;
  /** It was asked to close: until when (`performance.now()`) its going is the
   *  answer to that. */
  closing?: number;
  /** When it last came to the front (`performance.now()`). */
  fronted?: number;
  /** When its program last asked for it to come forward and might not have it
   *  (`performance.now()`). */
  wished?: number;
  /** Its parent waits for it. */
  modal: boolean;
  /** The window it is a sheet on; 0: it is a window of its own. */
  sheetOn: number;
  /** What the client said of its frame; null while it has not. */
  ownFrame: boolean | null;
  clientDecorated: ClientDecoration;
  /** Its picture is larger than the window: a shadow of its own is around it. */
  spare: boolean;
  limits: { minWidth: number; minHeight: number; maxWidth: number; maxHeight: number };
  /** How far past its window it takes the pointer. */
  reach?: WindowInputMargins;
  surface: WaylandSurfaceView | null;
  mounting: boolean;
  /** What it asked of its window before that was made. */
  readonly asked: WaylandServerEvent[];
  bound: boolean;
  /** It was put in its program's group of windows. */
  grouped?: boolean;
  /** That group, by the name the desktop knows it by. */
  group?: string;
  /** What its window was before it covered the screen. */
  fullscreen: {
    readonly frame: WaylandRect;
    readonly chrome: WaylandSize;
    readonly maximized: boolean;
  } | null;
  /** The state and size the program was last told. */
  told: string;
  toldSize: string;
  settle: ReturnType<typeof setTimeout> | undefined;
  /** The size of its window's body, once the desktop has changed it. */
  body?: WaylandSize | undefined;
  /** Its window is being resized, and follows what the program draws. */
  pace?: FramePace | undefined;
  /** Where the desktop put this dialog, until the user moves or resizes it. */
  put?: { left: number; top: number } | undefined;
  /** Its program places it, and was told that it is here. */
  zoned?: { x: number; y: number } | undefined;
  meter?: ResizeMeter | undefined;
  metering?: ReturnType<typeof setTimeout>;
  /** How much larger its window is than its picture, at rest. */
  chrome?: WaylandSize;
  /** The window being made for it: an earlier one that comes late is not. */
  turn?: object;
  stop: () => void;
}

interface Popup {
  readonly id: number;
  readonly view: WaylandPopupView;
  parent: number;
  dx: number;
  dy: number;
  size: WaylandSize;
  rect: WaylandRect;
  /** How high it lies, for a menu of a panel's. */
  lies: number;
  bound: boolean;
}

/** A surface outside any window: another program's panel, launcher or
 *  picture, or a wallpaper or saver of Yore's own. */
interface Layer {
  readonly id: number;
  /** What it asks; null for Yore's own, which fills its `screen`. */
  asked: (LayerRequest & { readonly pid: number }) | null;
  readonly screen: (() => WaylandRect) | null;
  z: number;
  /** How high it lies now (`clearQuestion`). */
  lies: number;
  /** It lies under a question. */
  low: boolean;
  /** It is to have the keyboard once it lies under none. */
  waits: boolean;
  readonly input: boolean;
  view: WaylandPopupView | null;
  rect: WaylandRect;
  /** The size it was last told. */
  told: string;
  /** Its picture's. */
  size: WaylandSize;
  bound: boolean;
  /** When it was last told to draw on. */
  presentedAt?: number;
}

export type OwnLayer = "wallpaper" | "saver";

/** The saver is over the lock screen too: a locked one shows it, and hears
 *  nothing (desktop.ts). */
const OWN_Z: Readonly<Record<OwnLayer, number>> = {
  wallpaper: Z_LAYERS.background,
  saver: Z_LAYERS.lock + 1,
};

/** Over the desktop's icons and under every window. */
const UNDER_WINDOWS = Z_LAYERS.sticky - 1;

/** A window following the pointer: a program asked, from a press on it, to be
 *  moved or resized. */
interface Grab {
  readonly id: number;
  readonly edges: number;
  readonly from: { readonly x: number; readonly y: number };
  readonly start: WaylandRect;
}

/** Chords the desktop keeps from programs: the window system's own family,
 *  everything with the system key, and Alt+F2 (Run). */
export function desktopChord(sample: Pick<WaylandKeySample, "modifiers" | "key">): boolean {
  const { ctrl, alt, meta } = sample.modifiers;
  return meta || (ctrl && alt) || (alt && sample.key === "F2");
}

/** How much of a window its program places stays to be seen. */
const ZONE_SEEN = 24;
/** The parent of what a program shows at the pointer while it drags. */
const DRAGGED = -1;
const DRAG_OFFSET = 12;

/** The files of a `text/uri-list`. */
export function pathsOf(list: string): string[] {
  return list.split(/\r?\n/).flatMap((line) => {
    if (!/^file:\/\//i.test(line)) return [];
    try {
      return [fileURLToPath(line)];
    } catch {
      return [];
    }
  });
}

/** How long a program brought forward may take to open its window. */
const RAISE_MS = 10_000;
/** How long before the word that it may come forward a program may have said
 *  which window it would have there: the two reach the desktop by different
 *  ways. */
const WISH_MS = 2000;
/** How long a program may take to open the window it says comes by itself. */
const INACTIVE_MS = 5000;
/** How long a program brought forward may take to say which window that is, or
 *  to open one, before its last used one comes. */
const CHOICE_MS = 500;

/** A window its program named one of a group. */
interface Grouped {
  readonly place: WindowGroupPlace;
  readonly covered: (side: CoveredSide) => void;
}

interface Place {
  readonly x: number;
  readonly y: number;
}

export interface LinuxClients {
  /** Handles what clients did since the last call. */
  pump(): void;
  /** The desktop has drawn a frame (`YORE_RESIZE_DEBUG`). */
  drew(): void;
  /** Runs `route`, which hands a press to the desktop: menus it is outside of
   *  are then taken down. */
  press(route: () => void): void;
  /** Runs `route`, which hands a release at a place to the desktop: what is
   *  dragged is let go there when no program is under it. */
  release(at: { readonly x: number; readonly y: number }, route: () => void): void;
  /** What is dragged goes nowhere. */
  letGo(): void;
  /** While the screen is locked no program has the keyboard, so none is what a
   *  screen reader reads as the window in use. Then it is given back. */
  lockChanged(locked: boolean): void;
  /** Writes text no key makes where the program that has the keyboard takes
   *  it; one that has not said that it has a text field gets none. */
  write(text: string): void;
  /** The pointer is at a place, and what is dragged goes with it; a mouse
   *  went `by`, though a program may hold the pointer still. */
  moved(at: Place, by?: Place): void;
  /** Takes the pointer from any program, until the user presses on a window or
   *  switches to it. */
  freePointer(): void;
  /** Whether a program's window, not its frame, is at a place. */
  covers(x: number, y: number): boolean;
  /** Whether something is dragged between programs. */
  dragging(): boolean;
  /** Drags files of the desktop's own on to programs. */
  dragFiles(paths: readonly string[]): boolean;
  /** Runs `route`, which hands a key to the desktop, and gives the key to the
   *  focused program when it was for it. */
  key(stroke: KeyStroke, route: () => void): void;
  /** What programs were sent goes out before the desktop draws. */
  flush(): void;
  /** The apps with a window, by the ids the desktop knows them by. */
  programs(): readonly string[];
  /** The open windows, and whose they are. */
  windows(): readonly OpenWindow[];
  /** Asks a window to close. */
  close(id: number): void;
  /** The process of the active window; 0 when that is no client's. */
  focusedPid(): number;
  /** Until released, the windows program `app` opens belong to window
   *  `parent` of the server's: over it, without a taskbar button. */
  openOver(parent: number, app: string): () => void;
  /** Until released, what process `pid` shows is no window: it is the
   *  desktop's own picture, or over everything. */
  showAs(pid: number, layer: OwnLayer, screen: () => WaylandRect): () => void;
  /** The window of process `pid` titled `title` belongs to a group of that
   *  program's; it may be still to come. `covered` hears which of its edges
   *  another window draws. */
  group(
    pid: number,
    title: string,
    place: WindowGroupPlace,
    covered: (side: CoveredSide) => void,
  ): void;
  /** Whether anybody sees the desktop now. While nobody does, every window's
   *  program is told that nobody sees it; the frames stop by themselves. */
  seen(on: boolean): void;
  /** The display, or the room on it, changed. */
  displayChanged(): void;
  /** The program of a window that shows and asks for the screen to stay on. */
  keepsAwake(): ScreenHolder | null;
  /** Until released, a window of process `pid` asks for a permission. */
  askingPermission(pid: number): () => void;
  /** The window `title` that process `pid` opens now leaves the keyboard where it
   *  is; without a title its next one does. */
  opensInactive(pid: number, title: string): void;
  /** Whether `root` is a window of such a program. */
  asksPermission(root: WidgetId): boolean;
  /** Lets process `pid` bring a window of its own forward: the one it asks
   *  for, or one it opens soon. Its last used one comes when it does neither.
   *  Not once the user went on elsewhere, `since` it was asked for included. */
  raise(pid: number, since: number): void;
  dispose(): void;
}

export function createLinuxClients(options: LinuxClientsOptions): LinuxClients {
  const { server, surfaces, host } = options;
  const toplevels = new Map<number, Toplevel>();
  /** The windows other programs open windows for, by those programs. */
  const askers = new Map<string, number>();
  /** The windows that belong together, by process and title: one that was
   *  put away and comes back is told of once. */
  const groups = new Map<number, Map<string, Grouped>>();
  const popups = new Map<number, Popup>();
  const layers = new Map<number, Layer>();
  /** Yore's own programs that show no window, by process. */
  const pictures = new Map<number, { readonly as: OwnLayer; readonly screen: () => WaylandRect }>();
  /** The programs that ask for a permission in a window of their own. */
  const permissions = new Set<{ readonly pid: number }>();
  /** The windows of programs that ask, under what another program shows. */
  let behind: ReadonlySet<Toplevel> = new Set();
  /** The windows that programs said come by themselves, and until when that is
   *  waited for. */
  let inactive: readonly {
    readonly pid: number;
    readonly title: string;
    readonly until: number;
  }[] = [];
  /** The room panels keep now. */
  let kept: readonly { readonly edge: Edge; readonly size: number }[] = [];
  let struts: (() => void)[] = [];
  /** The panel or launcher that has the keyboard, in place of any window. */
  let keyed = 0;
  /** The windows the screen is to stay on for. */
  const inhibitors = new Set<number>();
  let disposed = false;
  let grab: Grab | null = null;
  let lastInput = 0;
  /** Whose window the last key or press was for; 0: no program's. */
  let inputOf: number | string = 0;
  /** The program whose active window went as the user would have it, for as
   *  long as they press nothing more: its next window is what they wait for. */
  let awaited: {
    readonly of: number | string;
    readonly input: number;
    readonly until: number;
  } | null = null;
  /** The program that may bring its next window forward: one, and only while
   *  the user does nothing elsewhere. */
  let granted: { readonly pid: number; readonly until: number } | null = null;
  const isGranted = (pid: number) => granted?.pid === pid && performance.now() < granted.until;
  /** Until the program brought forward last has chosen its window. */
  let choosing: ReturnType<typeof setTimeout> | undefined;
  /** Its window comes forward by the desktop's choice, not by its own. */
  let isGuess = false;
  /** When the user last went on with something: with the program `pid`, or 0,
   *  typing at the desktop itself. A press on the desktop is not that: it may
   *  be one more on the icon whose window is slow to come. */
  let busy = { pid: 0, at: 0 };
  function withdraw() {
    granted = null;
    clearTimeout(choosing);
  }
  function goesOn(pid: number) {
    busy = { pid, at: lastInput };
    if (granted?.pid !== pid) withdraw();
  }
  let pressed = 0;
  /** Something is dragged between programs, wherever the pointer goes:
   *  `files` it may leave here, `own` those of the desktop. */
  let dragging: { readonly files: boolean; readonly own?: readonly string[] } | null = null;
  /** Its picture, at the pointer. */
  let dragIcon = 0;
  /** They were let go on the desktop, and which they are is asked for. */
  let dropping: { readonly told: ReturnType<NonNullable<typeof options.drop>> | undefined } | null =
    null;
  let heard = false;
  /** Where the pointer last was over a program's surface. */
  const pointer = { x: 0, y: 0 };
  let hovered = 0;
  /** A program holds the pointer. */
  let holding = false;
  /** The window that may hold it: the last one the user pressed on or switched
   *  to, unless they took the pointer back since (0). What a program does
   *  never changes it, or one could keep the pointer from them. */
  let mayHold = 0;
  /** Whose surface has the keyboard. */
  let keyboardOf: number | null = null;
  let isLocked = false;
  /** The held keys whose sign was written, and to whom: nobody was told of the
   *  key. */
  const signs = new Map<number, number | null>();
  /** The user's own press or key is being handled. */
  let byUser = false;
  let cursor: WaylandCursor = { name: "default" };
  /** The screens are off and nobody looks from elsewhere, or they are another
   *  session's. */
  let dark = false;

  const viewOf = (id: number): WaylandSurfaceView | WaylandPopupView | null =>
    toplevels.get(id)?.surface ?? popups.get(id)?.view ?? layers.get(id)?.view ?? null;
  const rectOf = (id: number): WaylandRect | null =>
    toplevels.get(id)?.surface?.clientRect() ??
    popups.get(id)?.rect ??
    layers.get(id)?.rect ??
    null;
  /** The desktop has shown `id`'s last picture: it may draw the next, a
   *  wallpaper or saver not before its time. */
  function presented(id: number) {
    const layer = layers.get(id);
    const wait =
      layer && !layer.asked
        ? (layer.presentedAt ?? -Infinity) + (options.pictureMs?.() ?? 0) - performance.now()
        : 0;
    if (wait > 1) {
      setTimeout(() => {
        if (!disposed && layers.get(id) === layer) presented(id);
      }, wait);
      return;
    }
    if (layer) layer.presentedAt = performance.now();
    server.presented(id);
  }

  const resizing = (top: Toplevel): boolean =>
    (grab?.id === top.id && grab.edges !== 0) || (top.win !== null && host.isResizing(top.win));

  function bind(id: number, target: Toplevel | Popup | Layer, size: WaylandSize) {
    const view = viewOf(id);
    if (!view || target.bound) return;
    target.bound = true;
    surfaces.claim(id, () =>
      view.transfer(size.width, size.height, () => {
        if (!disposed && viewOf(id)) presented(id);
      }),
    );
  }

  /** The view that holds the pointer while a button is down on it. */
  let capturing: {
    readonly view: Pick<WaylandSurfaceView, "releasePointer">;
    readonly pointerId: number;
  } | null = null;

  /** The last press on a program's window while a button is down: where, and by
   *  which pointer. */
  let held: {
    readonly id: number;
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
  } | null = null;
  /** The buttons programs were told are down, and not yet that they are up. */
  const down = new Set<PointerButton>();
  /** Tells that all of them are up, but for the one `kept`. */
  function letGo(kept?: PointerButton): void {
    for (const button of down) if (button !== kept) server.button(button, true);
    down.clear();
    held = null;
  }

  // --- input -----------------------------------------------------------------
  function follow(sample: WaylandPointerSample): boolean {
    if (!grab) return false;
    const top = toplevels.get(grab.id);
    if (!top?.win || sample.phase === "up" || sample.phase === "cancel") {
      grab = null;
      top?.pace?.end();
      return false;
    }
    if (sample.phase !== "move") return true;
    const dx = sample.clientX - grab.from.x;
    const dy = sample.clientY - grab.from.y;
    const { limits } = top;
    const next = computeResizeGeometry(
      { left: grab.start.left, top: grab.start.top, w: grab.start.width, h: grab.start.height },
      grab.edges,
      dx,
      dy,
      { w: limits.minWidth || 60, h: limits.minHeight || 60 },
      { w: limits.maxWidth, h: limits.maxHeight },
    );
    const { edges } = grab;
    const { frame } = paced(
      top,
      { left: next.left, top: next.top, width: next.w, height: next.h },
      {
        x: edges & RESIZE_LEFT ? -1 : edges & RESIZE_RIGHT ? 1 : 0,
        y: edges & RESIZE_TOP ? -1 : edges & RESIZE_BOTTOM ? 1 : 0,
      },
    );
    top.win.setFrame(frame);
    return true;
  }

  /** The user turned to window `id`. */
  function turnedTo(id: number) {
    if (options.shut()) return;
    mayHold = id;
    server.allowHold(id);
  }

  function freePointer() {
    mayHold = 0;
    server.allowHold(0);
    if (!holding) return;
    holding = false;
    options.holdPointer(null);
  }

  /** Runs `route`, what the desktop does with the user's press or key. */
  function asUser(route: () => void) {
    byUser = true;
    try {
      route();
    } finally {
      byUser = false;
    }
  }

  /** The program a window is of. All X11 windows are one process's: there it
   *  is the app they say. */
  const programOf = (top: Toplevel): number | string =>
    top.pid !== 0 && top.pid === server.x11Speaker() ? (top.app ?? top.appId) : top.pid;

  /** The active window goes. Its program's next one is waited for where that is
   *  the user's doing (they closed it, or pressed in it last), and where they
   *  did nothing since it came, as with a picture shown while a program
   *  starts. */
  function awaitNext(top: Toplevel) {
    const of = programOf(top);
    if (!of) return;
    const now = performance.now();
    if (now < (top.closing ?? 0) || inputOf === of || lastInput < (top.fronted ?? 0))
      awaited = { of, input: lastInput, until: now + NEXT_WINDOW_MS };
  }

  /** Whether this new window is the one the user waits for. */
  function isAwaited(top: Toplevel): boolean {
    if (awaited?.of !== programOf(top)) return false;
    const { input, until } = awaited;
    awaited = null;
    return input === lastInput && performance.now() < until;
  }

  /** The window surface `id` is of; 0 for one outside any window. */
  function windowOf(id: number): number {
    const popup = popups.get(id);
    if (popup) return windowOf(popup.parent);
    return toplevels.has(id) ? id : 0;
  }

  function wirePointer(
    id: number,
    view: Pick<
      WaylandSurfaceView,
      "onPointer" | "onWheel" | "capturePointer" | "releasePointer" | "setCursor"
    >,
    focus?: () => void,
  ) {
    const at = (x: number, y: number) => {
      const rect = rectOf(id);
      return rect ? { x: x - rect.left, y: y - rect.top } : null;
    };
    view.onPointer((sample) => {
      // While something is dragged, `moved` and `release` speak for it.
      if (disposed || dragging) return;
      pointer.x = sample.clientX;
      pointer.y = sample.clientY;
      if (sample.phase === "leave") {
        if (hovered === id) {
          hovered = 0;
          server.leave();
        }
        return;
      }
      if (hovered !== id) {
        hovered = id;
        view.setCursor(cursor);
      }
      const following = follow(sample);
      const place = at(sample.clientX, sample.clientY);
      if (!place) return;
      if (!following) server.motion(id, place.x, place.y);
      const button = sample.button;
      if (sample.phase === "down") {
        pressed = id;
        held = {
          id,
          pointerId: sample.pointerId,
          x: sample.clientX,
          y: sample.clientY,
        };
        capturing = { view, pointerId: sample.pointerId };
        turnedTo(windowOf(id));
        focus?.();
        view.capturePointer(sample.pointerId);
        if (isButton(button)) {
          down.add(button);
          server.button(button, false);
        }
      } else if (sample.phase === "up" || sample.phase === "cancel") {
        // One it heard of already, when the press became a move of its window, is
        // not among them.
        if (sample.phase === "cancel") letGo();
        else if (isButton(button) && down.delete(button)) server.button(button, true);
        if (down.size) return;
        held = null;
        view.releasePointer(sample.pointerId);
      }
    });
    view.onWheel?.((dx, dy, x, y) => {
      if (disposed) return;
      const place = at(x, y);
      if (!place) return;
      server.motion(id, place.x, place.y);
      const steps = (delta: number) => Math.round((delta / WHEEL_CLICK) * 120);
      // Only whole clicks are a wheel's; a touchpad's distances have none.
      const clicks = Number.isInteger(dx / WHEEL_CLICK) && Number.isInteger(dy / WHEEL_CLICK);
      server.axis(dx, dy, clicks ? steps(dx) : 0, clicks ? steps(dy) : 0);
    });
  }

  /** The program whose window, not its frame, is at a point (0: none). */
  function programAt(x: number, y: number): number {
    for (const top of toplevels.values()) {
      if (!top.win || !host.isFrontmostAt(top.win, x, y)) continue;
      const rect = top.surface?.clientRect();
      return rect &&
        x >= rect.left &&
        y >= rect.top &&
        x < rect.left + rect.width &&
        y < rect.top + rect.height
        ? top.id
        : 0;
    }
    return 0;
  }

  // --- toplevels -------------------------------------------------------------
  /** What the program draws around its window. A picture no bigger than the
   *  window has no shadow in it: that is the desktop's to draw. */
  const decorated = (top: Toplevel, content?: ContentEvent): ClientDecoration => {
    const { width, height } = content?.buffer ?? {};
    if (content) top.spare = clientDrawsDecorations(null, content.geometry, width, height);
    return (top.ownFrame ?? top.spare) && (top.spare || "no-shadow");
  };

  function tellSize(top: Toplevel, now: boolean, size: WaylandSize) {
    const width = Math.round(size.width);
    const height = Math.round(size.height);
    if (width < 1 || height < 1) return;
    const next = `${String(width)}x${String(height)}${now ? "~" : ""}`;
    if (next === top.toldSize) return;
    top.toldSize = next;
    server.resize(top.id, { width, height }, now);
    top.meter?.asked({ width, height });
  }

  /** Follows each resize, from its first frame until its picture fits. */
  function measure(top: Toplevel) {
    const { win, _bufW: width, _bufH: height } = top;
    if (!win || width === undefined || height === undefined) return;
    const frame = win.frame();
    const active = resizing(top) || host.isMorphing(win);
    if (!active && !top.meter)
      top.chrome = { width: frame.width - width, height: frame.height - height };
    if (active) top.meter ??= resizeMeter();
    const { chrome, meter } = top;
    if (!meter || !chrome) return;
    const room = { width: frame.width - chrome.width, height: frame.height - chrome.height };
    // Where it is, and the picture's pixels: more or fewer than its size has
    // on this display, and it is stretched.
    const [layer] = server.layers(top.id);
    const px = layer ? `${String(layer.size.width)}x${String(layer.size.height)}` : "none";
    const at = `@${String(Math.round(frame.left))},${String(Math.round(frame.top))}`;
    meter.shown({ width, height }, room, top.pace?.wanted ?? room, `${at} of ${px}`);
    clearTimeout(top.metering);
    // What happens right after it counts too.
    top.metering = setTimeout(() => {
      if (disposed || toplevels.get(top.id) !== top) return;
      if (resizing(top) || host.isMorphing(win)) return;
      console.log(`${meter.report()} (${win.label()})`);
      top.meter = undefined;
    }, 700);
  }

  /** Shows its picture as large as it was drawn, whatever size its window is
   *  by now, at the corner that stays put: one that comes late is never
   *  stretched. */
  function fit(top: Toplevel) {
    const { win, surface, pace, _bufW: width, _bufH: height } = top;
    if (!win || !surface || width === undefined || height === undefined) return;
    // One that covers the display fills it, at whatever size it draws.
    if (top.fullscreen) {
      surface.hold(null);
      return;
    }
    let room = top.body;
    if (pace) {
      const frame = win.frame();
      room = {
        width: frame.width - pace.chrome.width,
        height: frame.height - pace.chrome.height,
      };
    }
    const covers = !room || (width > room.width - 1 && height > room.height - 1);
    // What its picture does not reach is solid; around one with a shadow of
    // its own there is nothing to fill.
    win.setBacked(!covers && top.clientDecorated !== true);
    surface.hold({
      width,
      height,
      side: pace?.edge && pace.edge.x < 0 ? "right" : "left",
      end: pace?.edge && pace.edge.y < 0 ? "bottom" : "top",
    });
  }

  /** How much larger a window at rest is than what is in it. */
  function chromeOf(top: Toplevel, win: WaylandWindow): WaylandSize {
    const frame = win.frame();
    const { width, height } = top.body ?? { width: top._bufW ?? 1, height: top._bufH ?? 1 };
    return { width: frame.width - width, height: frame.height - height };
  }

  /** Starts following what the program draws. */
  function pace(top: Toplevel, win: WaylandWindow, chrome = chromeOf(top, win)): FramePace {
    const picture = { width: top._bufW ?? 1, height: top._bufH ?? 1 };
    // From here on it is where the user puts it.
    top.put = undefined;
    top.pace?.dispose();
    clearTimeout(top.settle);
    const made = new FramePace(
      {
        frame: () => win.frame(),
        setFrame: (next) => {
          win.setFrame(next);
        },
        tell: (size, passing) => {
          tellSize(top, passing, size);
        },
        stalled: () => {
          top.meter?.stalled();
        },
        done: (asked) => {
          if (disposed || top.pace !== made) return;
          top.pace = undefined;
          const now = win.frame();
          top.body = { width: now.width - chrome.width, height: now.height - chrome.height };
          top._framedSize = undefined;
          if (top._bufW === undefined || top._bufH === undefined) return;
          const size = { width: top._bufW, height: top._bufH };
          applySize(top, size);
          fit(top);
          // The size it chose is what it hears again with its next state, not
          // the one it did not take.
          if (!asked && !top.fullscreen && !host.frameState(win).maximized)
            tellSize(top, false, size);
        },
      },
      picture,
      chrome,
    );
    top.pace = made;
    return made;
  }

  /** Where a window that is to be at `wanted` is now: it goes there with the
   *  program's picture. */
  function paced(top: Toplevel, wanted: WaylandRect, edge: WindowResizeEdge | null) {
    if (!top.win || top.fullscreen || top._bufW === undefined)
      return { frame: wanted, waiting: false };
    const own = top.pace && !top.pace.ended ? top.pace : pace(top, top.win);
    return own.ask(wanted, edge);
  }

  /** Tells the program what its window is: maximized, covering the display,
   *  or where nobody can see it. */
  function tellState(top: Toplevel) {
    if (!top.win) return;
    const state = {
      maximized: host.frameState(top.win).maximized,
      fullscreen: top.fullscreen !== null,
      suspended: dark || behind.has(top) || !host.isPresented(top.win),
    };
    const next = JSON.stringify(state);
    if (next === top.told) return;
    top.told = next;
    server.state(top.id, state);
  }

  /** Puts the windows that are here in the groups their programs named. */
  function joinGroups() {
    for (const top of toplevels.values()) {
      const named = groups.get(top.pid)?.get(top.title.trim());
      if (!top.win || top.grouped || !named) continue;
      const { place, covered } = named;
      top.grouped = true;
      const { app } = options.identify(top.appId, top.pid);
      // A group is one process's: no other program joins it by its name.
      // Written so that no name a program chose reads as another's.
      const own = [app, place.group].map(encodeURIComponent).join("/");
      const taken = [...toplevels.values()].some(
        (each) => each.group === own && each.pid !== top.pid,
      );
      top.group = taken ? `${own}/${String(top.pid)}` : own;
      host.setTaskButtonHidden(top.win, !place.lead);
      host.joinGroup(top.win, { ...place, group: top.group }, covered);
    }
  }

  /** The window `top` goes with: the nearest it belongs to that shows. None
   *  where they belong to each other, which no window may be lost for. */
  function ownerOf(top: Toplevel): Toplevel | null {
    let owner: Toplevel | null = null;
    const seen = new Set<Toplevel>();
    for (let at = toplevels.get(top.parent); at && !seen.has(at); at = toplevels.get(at.parent)) {
      if (at === top) return null;
      seen.add(at);
      if (at.win) owner ??= at;
    }
    return owner;
  }

  /** Dialogs and palettes go where their window goes, and have no taskbar
   *  button. */
  function belong() {
    const changed = [...toplevels.values()].flatMap((top) => {
      const owner = ownerOf(top)?.win ?? null;
      return top.win && !top.sheetOn && owner !== (top.owner ?? null) ? [{ top, owner }] : [];
    });
    // Those that belong to none first: one may own what owned it.
    changed.sort((a, b) => Number(a.owner !== null) - Number(b.owner !== null));
    for (const { top, owner } of changed) {
      if (!top.win) continue;
      top.owner = owner;
      host.setOwner(top.win, owner);
      if (owner) continue;
      const label = top.title.trim() || options.identify(top.appId, top.pid).label;
      host.setTaskButtonHidden(top.win, hideFromTaskbar(label));
    }
  }

  /** Those whose window went, of all that went lately: none of them is another
   *  window for the rest. */
  const leftOver = new Set<Toplevel>();
  /** The windows that belonged to one the user closed are asked to close too:
   *  those that are left over once their program has had time to give them to
   *  another window, and has no other. Its program may say no. */
  function closeLeftOver(orphans: readonly Toplevel[]) {
    // An X11 window that cannot be asked is closed by ending its program, with
    // all that is unsaved in it.
    const left = orphans.filter((each) => each.pid !== server.x11Speaker());
    if (!left.length) return;
    for (const each of left) leftOver.add(each);
    setTimeout(() => {
      if (disposed) return;
      for (const each of leftOver)
        if (toplevels.get(each.id) !== each || each.parent) leftOver.delete(each);
      const leadOf = (top: Toplevel): Toplevel => {
        let lead = top;
        for (let owner = ownerOf(lead); owner; owner = ownerOf(lead)) lead = owner;
        return lead;
      };
      const others = [...toplevels.values()].filter((each) => !leftOver.has(leadOf(each)));
      for (const each of left) {
        if (!leftOver.has(each) || others.some((other) => other.pid === each.pid)) continue;
        each.closing = Infinity;
        server.close(each.id);
      }
    }, LEFT_OVER_MS);
  }

  /** The user goes on with a window: if it was asked to close, it soon either
   *  is gone or was kept. */
  function used(top: Toplevel) {
    leftOver.delete(top);
    if (top.closing !== undefined) top.closing = Math.min(top.closing, performance.now() + KEPT_MS);
  }

  /** What is over a window's own content: the last sheet on it, or it. */
  function front(top: Toplevel): Toplevel {
    for (const each of toplevels.values()) if (each.sheetOn === top.id) return front(each);
    return top;
  }

  const nameOf = (top: Toplevel) =>
    options.identify(top.appId, top.pid).label || top.title || "A program";
  const isYores = (top: Toplevel) => top.appId.startsWith("computer.yore.");

  /** What a sheet hangs from, or null for a window of its own. A Yore app
   *  asks for a sheet: its dialogs that are none have no parent, or do not
   *  keep it waiting. No other program can, and its modal dialogs are the
   *  windows it made them. */
  function sheetFor(top: Toplevel): WaylandSheet | null {
    const parent = top.modal && isYores(top) ? toplevels.get(top.parent) : undefined;
    if (!parent || parent.pid !== top.pid) return null;
    const under = front(parent);
    if (under === top || !under.win || !host.takesSheet(under.win)) return null;
    top.sheetOn = under.id;
    return {
      on: under.win,
      titlebar: under.sheetOn ? 0 : YORE_TITLEBAR,
      failed(error) {
        if (disposed || top.sheetOn !== under.id || toplevels.get(top.id) !== top) return;
        console.error("[linux-desktop] a sheet could not be shown:", error);
        loosen(top);
      },
    };
  }

  /** The dialog a window waits for: it can do nothing until that is gone. */
  const waitsFor = (top: Toplevel) =>
    [...toplevels.values()]
      .filter((each) => ownerOf(each) === top && each.modal && !each.sheetOn && each.win)
      .at(-1);

  /** Shows a sheet again as a window of its own: the one it was on is gone. */
  function loosen(top: Toplevel) {
    const { win } = top;
    top.sheetOn = 0;
    top.modal = false;
    clearTimeout(top.settle);
    top.stop();
    top.stop = () => {};
    top.win = null;
    top.owner = null;
    top.surface = null;
    top.bound = false;
    top.mounting = false;
    top.told = "";
    top.toldSize = "";
    top.pace?.dispose();
    top.pace = top.body = undefined;
    if (win) {
      host.setCloseAction(win, null);
      host.close(win);
    }
    if (top._bufW === undefined || top._bufH === undefined) return;
    show(top, { width: top._bufW, height: top._bufH });
  }

  function show(top: Toplevel, content: MountContent) {
    void mount(top, content).catch((error: unknown) => {
      if (toplevels.get(top.id) !== top) return;
      top.mounting = false;
      if (top.sheetOn) loosen(top);
      else console.error("[linux-desktop] a program's window could not be made:", error);
    });
  }

  /** What a window is called. */
  const titleOf = (top: Toplevel, identity: ClientIdentity): string =>
    // A window of the program's beside its first (a question of its) says
    // what it is.
    (top.parent ? undefined : identity.title) ?? (top.title.trim() || identity.label);

  async function mount(top: Toplevel, content: MountContent) {
    if (top.mounting || top.win) return;
    top.mounting = true;
    let identity = options.identify(top.appId, top.pid);
    // All X11 windows are one process's, and many say no name we know: one is
    // of the program that is being started.
    const x11 = top.pid !== 0 && top.pid === server.x11Speaker();
    const start = x11 ? (options.starting?.(identity.unknown ? null : identity.app) ?? null) : null;
    if (start) identity = { app: start.id, label: start.label };
    top.app = identity.app;
    if (content.geometry) top.clientDecorated = decorated(top, content as ContentEvent);
    // One opened on behalf of another program's window is that window's dialog.
    const asker = askers.get(identity.app);
    if (!top.parent && asker !== undefined && toplevels.has(asker)) top.parent = asker;
    const sheet = sheetFor(top);
    const turn = {};
    top.turn = turn;
    const title = titleOf(top, identity);
    const mounted = await host.mountToplevel({
      app: identity.app,
      instanceKey: `wayland-${String(top.id)}`,
      title,
      ...(identity.icon ? { icon: identity.icon } : {}),
      clientDecorated: top.clientDecorated,
      // A dialog belongs to its parent's button.
      hideFromTaskbar: hideFromTaskbar(title) || ownerOf(top) !== null,
      bodySize: { width: content.width, height: content.height },
      limits: top.limits,
      ...(sheet ? { sheet } : {}),
    });
    const { window: win, surface } = mounted;
    const stale = disposed || toplevels.get(top.id) !== top || top.turn !== turn;
    if (!stale) top.mounting = false;
    if (stale) {
      surface.dispose();
      host.setCloseAction(win, null);
      host.close(win);
      return;
    }
    top.win = win;
    top.surface = surface;
    win.setContentSizeLimits(top.limits);
    if (top.reach) win.setInputMargins(top.reach);
    const parent = ownerOf(top)?.win;
    belong();
    // One too large for the screen, and with a frame of its own, is maximized.
    const { maximized } = host.frameState(win);
    if (parent && !sheet && !maximized && !zones(top)) {
      const over = parent.frame();
      const own = win.frame();
      putDialog(top, win, {
        left: Math.round(over.left + (over.width - own.width) / 2),
        top: Math.round(over.top + (over.height - own.height) / 2),
      });
    }
    wirePointer(top.id, surface, () => {
      used(top);
      surface.focus();
    });
    surface.onKey((sample) => {
      if (desktopChord(sample)) return false;
      if (sample.kind === "down") used(top);
      heard = true;
      return true;
    });
    host.setCloseAction(win, () => {
      top.closing = Infinity;
      server.close(top.id);
    });
    const active = (on: boolean) => {
      if (on) {
        top.fronted = performance.now();
        delete top.wished;
        if (byUser) {
          turnedTo(top.id);
          goesOn(top.pid);
        }
        if (granted?.pid === top.pid && !isGuess) withdraw();
        // The keyboard is no use to it: the dialog has it.
        const dialog = waitsFor(top)?.win;
        if (dialog)
          queueMicrotask(() => {
            if (host.frameState(win).active) dialog.activate();
          });
        const over = front(top);
        (over.surface ?? surface).focus();
        if (!keyed) giveKeyboard(over.surface ? over.id : top.id);
        tellCovered();
        placeAllPopups();
        return;
      }
      // Between two programs' windows the old one goes before the new one
      // comes: the keyboard is given up only when none has come.
      queueMicrotask(() => {
        if (disposed) return;
        tellCovered();
        for (const other of toplevels.values())
          if (other.win && host.frameState(other.win).active) return;
        placeAllPopups();
        focusDesktop();
      });
    };
    win.onActiveChange(active);
    if (host.frameState(win).active) active(true);
    joinGroups();
    win.setPacer({
      frame: (wanted, edge) => paced(top, wanted, edge),
      end: () => {
        top.pace?.end();
      },
    });
    win.onGeometrySettled(() => {
      fit(top);
      sayZoned(top);
      placeAllPopups();
    });
    win.onContentResize((width, height) => {
      clearTimeout(top.settle);
      top.body = { width, height };
      fit(top);
      clearQuestion();
      if (top.pace) return;
      top.settle = setTimeout(() => {
        if (disposed || top.pace) return;
        const size = shellResizedBody(top, { width, height }, { isResizing: () => false });
        if (!size) return;
        // A program that keeps its size answers with the picture it had: the
        // window goes back to that.
        top._framedSize = undefined;
        tellSize(top, false, size);
      }, RESIZE_SETTLE_MS);
    });
    top.stop = host.onPresentationChange(win, () => {
      tellState(top);
    });
    // What it asked for meanwhile is done below: it is not told first that it
    // has none of that.
    if (!top.asked.length) tellState(top);
    // It may have drawn again while its window was made.
    const size = { width: top._bufW ?? content.width, height: top._bufH ?? content.height };
    surface.setBacking(size.width, size.height);
    bind(top.id, top, size);
    surfaces.drawn(top.id, size);
    fit(top);
    applySize(top, size);
    if (maximized) tellSize(top, false, host.workingArea(win));
    // A window takes the keyboard from its own program's, never from
    // another's. Not where its owner is out of sight, as it is then too: that
    // would bring both back, or go to their desktop, while the user types.
    // So does the first window of a program the user started, if they did
    // nothing since; one that comes up later on its own waits to be picked.
    // (Those it opens with it are made after it.) And the next one of a program
    // whose window the user just closed, a question they answered say. None that
    // its program says comes by itself.
    // (By its title: the user may have opened another of the program's.)
    inactive = inactive.filter(({ until }) => performance.now() < until);
    const announced = parent
      ? undefined
      : inactive.find(
          ({ pid, title: its }) => pid === top.pid && (!its || its === top.title.trim()),
        );
    inactive = inactive.filter((each) => each !== announced);
    const comesInactive = announced !== undefined;
    const next = !comesInactive && isAwaited(top);
    const first = [...toplevels.values()].every(
      (each) => each === top || each.pid !== top.pid || !each.win,
    );
    const age = first && !parent && !x11 ? (options.processAge?.(top.pid) ?? null) : null;
    if (
      !comesInactive &&
      ((parent && host.frameState(parent).active) ||
        ((!parent || host.isPresented(parent)) &&
          (next ||
            [...toplevels.values()].some(
              (each) => each.pid === top.pid && each.win && host.frameState(each.win).active,
            ))) ||
        isGranted(top.pid) ||
        (age !== null && age < performance.now() - lastInput) ||
        (start && !parent && start.at > lastInput))
    )
      win.activate();
    else if (parent && !host.isPresented(parent)) {
      // It is out of sight with its window: that one's button says so.
      let lead = top;
      for (let owner = ownerOf(lead); owner; owner = ownerOf(lead)) lead = owner;
      if (lead.win) host.setAttention(lead.win, true);
    }
    for (const event of top.asked.splice(0)) handle(event);
    tellState(top);
  }

  /** Whether its program is about to say where it goes. */
  const zones = (top: Toplevel) => top.asked.some((event) => event.type === "zoned");

  /** Puts a window where its program wants it in the room windows have, or as
   *  near to that as part of it can be seen and moved. */
  function zone(top: Toplevel, wanted: { readonly x: number; readonly y: number }) {
    const { win } = top;
    if (!win) return;
    const room = options.free();
    const { width } = win.frame();
    const within = (at: number, least: number, most: number) =>
      Math.round(Math.max(least, Math.min(at, most)));
    top.zoned = { x: Number.NaN, y: Number.NaN };
    // Not from under the user's hand, nor out of the whole screen.
    if (!resizing(top) && !top.pace && !top.fullscreen && !host.frameState(win).maximized) {
      top.put = undefined;
      win.setFrame({
        left: room.left + within(wanted.x, ZONE_SEEN - width, room.width - ZONE_SEEN),
        top: room.top + within(wanted.y, 0, room.height - ZONE_SEEN),
      });
    }
    sayZoned(top);
  }

  /** Tells a program that places its windows where one is now. */
  function sayZoned(top: Toplevel) {
    const { win, zoned } = top;
    if (!win || !zoned) return;
    const room = options.free();
    const frame = win.frame();
    const x = Math.round(frame.left - room.left);
    const y = Math.round(frame.top - room.top);
    if (x === zoned.x && y === zoned.y) return;
    top.zoned = { x, y };
    const body = top.surface?.clientRect();
    const own = !body || top.clientDecorated;
    server.zoned(
      top.id,
      { x, y },
      {
        top: own ? 0 : Math.round(body.top - frame.top),
        left: own ? 0 : Math.round(body.left - frame.left),
        right: own ? 0 : Math.round(frame.left + frame.width - body.left - body.width),
        bottom: own ? 0 : Math.round(frame.top + frame.height - body.top - body.height),
      },
    );
  }

  /** Puts a dialog at a place, or as near to it as lies on its screen. */
  function putDialog(top: Toplevel, win: WaylandWindow, at: { left: number; top: number }) {
    const { width, height } = win.frame();
    const fit = fitWindowToWorkArea(
      { ...at, width, height },
      options.free({ ...at, width, height }),
      {
        minWidth: 0,
        minHeight: 0,
        resizable: false,
        maximizable: false,
      },
    );
    top.put = { ...at, ...(fit.kind === "move" ? fit.geometry : {}) };
    win.setFrame(top.put);
  }

  function applySize(top: Toplevel, size: WaylandSize) {
    if (top.fullscreen || top.pace) return;
    applyWaylandBodySize(top, size.width, size.height, {
      setBodySize: host.setBodySize,
      isMaximized: (win) => host.frameState(win).maximized,
      isResizing: () => resizing(top),
    });
    // Many a dialog takes its real size only after its first picture.
    const { win, put } = top;
    const now = win?.frame();
    if (win && put && now?.left === put.left && now.top === put.top) putDialog(top, win, put);
  }

  // --- outside any window ----------------------------------------------------
  /** No surface has taken the key now being told. */
  const unheard = () => {
    heard = false;
  };

  function giveKeyboard(id: number | null) {
    keyboardOf = id;
    if (!isLocked) server.activate(id);
  }

  /** The keyboard with no window active: the panel's that has it, else the
   *  wallpaper's, which hears what is pressed on the bare desktop. */
  function focusDesktop() {
    if (!keyed) giveKeyboard(wallpaper()?.id ?? null);
  }

  /** The wallpaper, where each monitor has one the one under the pointer. */
  const wallpaper = () => {
    const shown = [...layers.values()].filter(
      (layer) => !layer.asked && layer.z === OWN_Z.wallpaper && layer.view,
    );
    if (shown.length < 2) return shown[0];
    const at = { left: pointer.x, top: pointer.y, width: 0, height: 0 };
    const under = screenOf(
      at,
      shown.map(({ rect }) => rect),
    );
    return shown.find(({ rect }) => rect === under);
  };

  const activeWindow = () =>
    [...toplevels.values()].find((top) => top.win && host.frameState(top.win).active);

  /** Gives the keyboard to panel `id`, or back to the active window (0). */
  function giveKeys(id: number) {
    if (keyed === id) return;
    keyed = id;
    if (id) {
      giveKeyboard(id);
      return;
    }
    const active = activeWindow();
    if (active) giveKeyboard(front(active).id);
    else focusDesktop();
  }

  function tellLayer(layer: Layer, rect: WaylandRect) {
    layer.rect = rect;
    const told = `${String(rect.width)}x${String(rect.height)}`;
    if (told === layer.told) return;
    layer.told = told;
    server.resize(layer.id, sizeOf(rect));
  }

  /** What the taskbar leaves of its screen. The room that programs keep
   *  themselves is not taken from what they share. */
  function besideTaskbar(): WaylandRect {
    let { left, top, width, height } = options.free();
    for (const { edge, size } of kept) {
      if (edge === "top" || edge === "bottom") height += size;
      else width += size;
      if (edge === "top") top -= size;
      if (edge === "left") left -= size;
    }
    return { left, top, width, height };
  }

  let overlaid = false;
  function tellOverlaid() {
    if (!options.overlays || (!layers.size && !overlaid)) return;
    const [screen, room] = [options.screen(), besideTaskbar()];
    const over = ({ left, top, width, height }: WaylandRect) => {
      const right = Math.min(left + width, screen.left + screen.width);
      const bottom = Math.min(top + height, screen.top + screen.height);
      const [x, y] = [Math.max(left, screen.left), Math.max(top, screen.top)];
      if (x >= right || y >= bottom) return false;
      return (
        x < room.left ||
        y < room.top ||
        right > room.left + room.width ||
        bottom > room.top + room.height
      );
    };
    const above = ({ lies }: Layer | Popup) => lies >= Z_LAYERS.taskbar;
    const on =
      [...layers.values()].some(
        (layer) => layer.asked && layer.view && above(layer) && over(shownAt(layer)),
      ) || [...popups.values()].some((popup) => above(popup) && over(popup.rect));
    if (on === overlaid) return;
    overlaid = on;
    options.overlays(on);
  }

  function arrange() {
    const asked = new Map<Layer, LayerRequest>();
    for (const layer of layers.values()) {
      if (layer.asked) asked.set(layer, layer.asked);
      else if (layer.screen) {
        // A monitor's edges may lie between two pixels; its neighbor's are there
        // too. A picture's do not.
        const { left, top, width, height } = layer.screen();
        const [x, y] = [Math.round(left), Math.round(top)];
        tellLayer(layer, {
          left: x,
          top: y,
          width: Math.round(left + width) - x,
          height: Math.round(top + height) - y,
        });
        placeLayer(layer);
      }
    }
    const placed = arrangeLayers(asked, options.screen(), besideTaskbar());
    const keeps: { edge: Edge; size: number }[] = [];
    for (const [layer, { rect, strut }] of placed) {
      tellLayer(layer, rect);
      if (strut && layer.view) keeps.push(strut);
      placeLayer(layer);
    }
    clearQuestion();
    if (JSON.stringify(keeps) === JSON.stringify(kept)) return;
    kept = keeps;
    for (const release of struts) release();
    struts = keeps.map(({ edge, size }) => options.reserve(edge, size));
  }

  /** Where it shows, at its own size: one that has not yet drawn at the size it
   *  was told is not stretched to it. */
  function shownAt({ rect, size, asked }: Layer): WaylandRect {
    const edges = asked?.edges;
    return {
      left: edges?.right && !edges.left ? rect.left + rect.width - size.width : rect.left,
      top: edges?.bottom && !edges.top ? rect.top + rect.height - size.height : rect.top,
      width: size.width,
      height: size.height,
    };
  }
  function placeLayer(layer: Layer) {
    if (!layer.view) return;
    layer.view.place(shownAt(layer));
    placePopups(layer.id);
  }

  /** The layer surface `id` is, or is a popup of. */
  function layerOf(id: number): Layer | undefined {
    const popup = popups.get(id);
    return popup ? layerOf(popup.parent) : layers.get(id);
  }

  /** Whether it is in front: active, or a sheet on one that is. */
  function inFront(top: Toplevel): boolean {
    const under = toplevels.get(top.sheetOn);
    return (!!top.win && host.frameState(top.win).active) || (!!under && inFront(under));
  }

  /** While a program asks for a permission no panel, overlay or menu of
   *  another's lies on its windows in front, of which one is the question: one
   *  that would is under all windows for that long, still there beside them.
   *  One that has the keyboard and covers all of them stays, as a lock screen
   *  does: nobody can answer behind it. One that goes under gives the keyboard
   *  back, or the user would type to what they may not see, and has it again
   *  after that if it always has it. A program that asks hears that a window
   *  something still lies on is not seen. */
  function clearQuestion() {
    if (disposed) return;
    const pids = new Set([...permissions].map(({ pid }) => pid));
    const display = { left: 0, top: 0, ...options.display() };
    const asking = [...toplevels.values()].flatMap((top) => {
      const rect = pids.has(top.pid) && top.win && commonOf(top.win.frame(), display);
      return rect ? [{ top, rect, front: inFront(top) }] : [];
    });
    const before = behind;
    const now = new Set<Toplevel>();
    const turned: Layer[] = [];
    for (const layer of layers.values()) {
      const { asked, view, z } = layer;
      if (!asked || !view) continue;
      const at = shownAt(layer);
      const others = z > UNDER_WINDOWS ? asking.filter(({ top }) => top.pid !== asked.pid) : [];
      const fronts = others.filter(({ front }) => front);
      const shuts = asked.keys === "always" && fronts.every(({ rect }) => holds(at, rect));
      const goes = (rect: WaylandRect) =>
        !shuts && fronts.some((each) => commonOf(rect, each.rect));
      const settle = (it: Layer | Popup, rect: WaylandRect, low: boolean, over: number) => {
        lay(it, (low ? UNDER_WINDOWS : z) + over);
        if (low) return;
        for (const each of others) if (commonOf(rect, each.rect)) now.add(each.top);
      };
      const low = goes(at);
      settle(layer, at, low, 0);
      if (low !== layer.low) turned.push(layer);
      layer.low = low;
      for (const popup of popups.values())
        if (layerOf(popup.id) === layer) settle(popup, popup.rect, low || goes(popup.rect), 1);
    }
    behind = now;
    for (const top of new Set([...before, ...now])) if (toplevels.has(top.id)) tellState(top);
    for (const layer of turned) {
      const always = layer.asked?.keys === "always";
      if (layer.low) {
        if (keyed !== layer.id) continue;
        layer.waits = always;
        giveKeys(0);
      } else if (layer.waits) {
        layer.waits = false;
        if (always) giveKeys(layer.id);
      }
    }
  }

  /** Gives the keyboard to a panel that always has it, once it can be seen. */
  function keepKeys(layer: Layer) {
    if (layer.low) layer.waits = true;
    else giveKeys(layer.id);
  }

  function lay(it: Layer | Popup, z: number) {
    if (it.lies === z) return;
    it.lies = z;
    it.view?.setZ(z);
  }

  function addLayer(
    id: number,
    asked: Layer["asked"],
    z: number,
    input: boolean,
    screen: Layer["screen"] = null,
  ): Layer {
    const layer: Layer = {
      id,
      asked,
      screen,
      z,
      lies: z,
      low: false,
      waits: false,
      input,
      view: null,
      rect: { left: 0, top: 0, width: 1, height: 1 },
      told: "",
      size: { width: 1, height: 1 },
      bound: false,
    };
    layers.set(id, layer);
    return layer;
  }

  function layerContent(layer: Layer, size: WaylandSize) {
    // Yore's own shows nothing until it fills its screen.
    if (!layer.asked && `${String(size.width)}x${String(size.height)}` !== layer.told) return;
    const first = !layer.view;
    layer.size = size;
    if (first) {
      const view = host.mountLayer({
        z: layer.z,
        input: layer.input,
        // A saver is black where it draws nothing.
        covers: !layer.asked && layer.z === OWN_Z.saver,
      });
      layer.view = view;
      if (layer.input)
        wirePointer(layer.id, view, () => {
          if (layer.asked?.keys === "pressed") giveKeys(layer.id);
        });
    }
    if (layer.asked) arrange();
    else placeLayer(layer);
    bind(layer.id, layer, size);
    surfaces.drawn(layer.id, size);
    if (first && layer.asked?.keys === "always") keepKeys(layer);
    if (first && !layer.asked && options.bare()) focusDesktop();
  }

  function removeLayer(layer: Layer) {
    layers.delete(layer.id);
    layer.view?.dispose();
    if (keyed === layer.id) giveKeys(0);
    if (layer.asked) arrange();
  }

  function content(event: ContentEvent) {
    const size = { width: event.width, height: event.height };
    const layer = layers.get(event.id);
    if (layer) {
      layerContent(layer, size);
      return;
    }
    const top = toplevels.get(event.id);
    if (top) {
      top._bufW = size.width;
      top._bufH = size.height;
      top.meter?.drew(size);
      if (!top.win || !top.surface) {
        show(top, event);
        return;
      }
      top.surface.setBacking(size.width, size.height);
      surfaces.drawn(event.id, size);
      top.pace?.drew(size);
      fit(top);
      const own = decorated(top, event);
      if (own !== top.clientDecorated) decorate(top, own);
      applySize(top, size);
      return;
    }
    let popup = popups.get(event.id);
    if (!popup) {
      const over = layerOf(event.parent);
      const view = over
        ? host.mountLayer({ z: over.z + 1, input: true })
        : host.mountPopup({ stack: popups.size });
      popup = {
        id: event.id,
        view,
        parent: event.parent,
        dx: event.dx,
        dy: event.dy,
        size,
        rect: { left: 0, top: 0, width: 1, height: 1 },
        lies: over ? over.z + 1 : 0,
        bound: false,
      };
      popups.set(event.id, popup);
      if (event.parent === DRAGGED) dragIcon = event.id;
      else wirePointer(event.id, view);
    }
    Object.assign(popup, { parent: event.parent, dx: event.dx, dy: event.dy, size });
    place(popup);
    if (layerOf(event.id)) clearQuestion();
    bind(event.id, popup, size);
    surfaces.drawn(event.id, size);
  }

  function decorate(top: Toplevel, own: ClientDecoration) {
    top.clientDecorated = own;
    if (top.fullscreen) return;
    top.win?.setClientDecorated(own);
    top.surface?.setDragBlocked(own !== false);
  }

  let covered = false;
  function tellCovered() {
    const on = [...toplevels.values()].some((top) => {
      if (!top.fullscreen || !top.win || !host.frameState(top.win).active) return false;
      const [at, main] = [top.win.frame(), options.screen()];
      return at.left === main.left && at.top === main.top;
    });
    if (on === covered) return;
    covered = on;
    options.covers?.(on);
  }

  /** The monitor `at` is on; `display` is all of them. */
  const wholeScreen = (at: WaylandRect): WaylandRect =>
    screens().length > 1 ? screenOf(at) : { left: 0, top: 0, ...options.display() };

  function fullscreen(top: Toplevel, on: boolean) {
    if (!top.win || !top.surface || on === (top.fullscreen !== null)) return;
    if (on) {
      top.fullscreen = {
        frame: top.win.frame(),
        chrome: chromeOf(top, top.win),
        maximized: host.frameState(top.win).maximized,
      };
      top.pace?.dispose();
      top.pace = undefined;
      if (top.fullscreen.maximized) host.unmaximize(top.win);
      host.setCoversScreen(top.win, true);
      top.win.setClientDecorated(true);
      top.surface.setDragBlocked(true);
      const area = wholeScreen(top.fullscreen.frame);
      const { left, top: y, width, height } = area;
      top.win.setFrame({ left, top: y, width, height });
      tellSize(top, false, area);
    } else {
      const before = top.fullscreen;
      top.fullscreen = null;
      host.setCoversScreen(top.win, false);
      top.win.setClientDecorated(top.clientDecorated);
      top.surface.setDragBlocked(top.clientDecorated !== false);
      if (!before) return;
      // Its last pictures as large as the screen may still come: they are not
      // the size it wants its window back at.
      const back = pace(top, top.win, before.chrome);
      if (before.maximized) host.maximize(top.win);
      else {
        top.win.setFrame(before.frame);
        back.settle(before.frame);
      }
    }
    fit(top);
    tellState(top);
    tellCovered();
  }

  // --- popups ----------------------------------------------------------------
  function place(popup: Popup) {
    // Beside the pointer, never under it: what is there takes the drop.
    const parent =
      popup.parent === DRAGGED
        ? { left: pointer.x + DRAG_OFFSET, top: pointer.y + DRAG_OFFSET }
        : rectOf(popup.parent);
    if (!parent) return;
    popup.rect = {
      left: parent.left + popup.dx,
      top: parent.top + popup.dy,
      width: popup.size.width,
      height: popup.size.height,
    };
    // Out of sight, beside the display.
    const { width, height } = popup.rect;
    popup.view.place(
      coversActive(popup) ? { left: -width, top: -height, width, height } : popup.rect,
    );
    placePopups(popup.id);
  }
  /** The part of the desktop a popup opened from `parent` at `at` may use, on
   *  the screen it is opened on. The taskbar lies over what a window opens, so
   *  that stays beside it; a menu of a panel that lies over the taskbar, or of
   *  a window that covers it, may go anywhere. */
  function popupRoom(parent: number, at: WaylandRect): WaylandRect {
    let from = parent;
    // A chain that does not end is refused where it is shown.
    for (let steps = popups.size; steps > 0; steps--) from = popups.get(from)?.parent ?? from;
    const panel = layers.get(parent);
    const isOver = toplevels.get(from)?.fullscreen || (panel && panel.z + 1 >= Z_LAYERS.taskbar);
    return isOver ? wholeScreen(at) : options.free(at);
  }
  function placePopups(parent: number) {
    for (const popup of popups.values()) if (popup.parent === parent) place(popup);
  }
  /** Whether it lies on the active window, which is another program's. Popups
   *  are over all windows, and this one may be asking the user something. */
  function coversActive(popup: Popup): boolean {
    const own = toplevels.get(windowOf(popup.id));
    if (!own) return false;
    const active = activeWindow();
    if (!active?.win || programOf(active) === programOf(own)) return false;
    return commonOf(popup.rect, active.win.frame()) !== null;
  }
  /** Another window is active, or it lies elsewhere. */
  function placeAllPopups() {
    for (const id of toplevels.keys()) placePopups(id);
    clearQuestion();
  }

  // --- events ----------------------------------------------------------------
  function handle(event: WaylandServerEvent) {
    switch (event.type) {
      case "created": {
        const picture = pictures.get(event.pid);
        if (picture) {
          addLayer(event.id, null, OWN_Z[picture.as], false, picture.screen);
          arrange();
          return;
        }
        toplevels.set(event.id, {
          id: event.id,
          pid: event.pid,
          title: "",
          appId: "",
          parent: 0,
          modal: false,
          sheetOn: 0,
          ownFrame: null,
          clientDecorated: false,
          spare: false,
          limits: { minWidth: 0, minHeight: 0, maxWidth: 0, maxHeight: 0 },
          win: null,
          surface: null,
          mounting: false,
          asked: [],
          bound: false,
          fullscreen: null,
          told: "",
          toldSize: "",
          settle: undefined,
          stop: () => {},
        });
        return;
      }
      case "layer": {
        const known = layers.get(event.id);
        if (known) {
          known.asked = event;
          known.z = LAYER_Z[event.level];
        } else addLayer(event.id, event, LAYER_Z[event.level], true);
        arrange();
        if (known?.view && event.keys === "always") keepKeys(known);
        if (keyed === event.id && event.keys === "none") giveKeys(0);
        return;
      }
      case "pointer-held": {
        // Its word may be older than the user's.
        if (event.hold && options.shut()) mayHold = 0;
        if (event.hold && event.id !== mayHold) {
          server.allowHold(mayHold);
          return;
        }
        const rect = event.hold && rectOf(event.id);
        holding = !!rect;
        if (!event.hold || !rect) options.holdPointer(null);
        else if (event.hold.locked) options.holdPointer("locked");
        else {
          const { x, y, width, height } = event.hold.area;
          options.holdPointer({ left: rect.left + x, top: rect.top + y, width, height });
        }
        return;
      }
      case "inhibit":
        if (event.on) inhibitors.add(event.id);
        else inhibitors.delete(event.id);
        return;
      case "copied":
        options.copied?.(event.types);
        return;
      case "capture":
        if (options.capture) options.capture(event);
        else server.captured(event.id, null);
        return;
      case "content":
        content(event);
        return;
      case "drawn": {
        const top = toplevels.get(event.id);
        const popup = popups.get(event.id);
        if (top?.surface && top._bufW !== undefined && top._bufH !== undefined) {
          surfaces.drawn(event.id, { width: top._bufW, height: top._bufH });
          top.pace?.alive();
        } else if (popup) surfaces.drawn(event.id, popup.size);
        else {
          const layer = layers.get(event.id);
          if (layer?.view) surfaces.drawn(event.id, layer.size);
        }
        return;
      }
      case "destroyed":
        destroy(event.id);
        return;
      case "cursor":
        cursor = { name: event.name };
        viewOf(hovered)?.setCursor(cursor);
        return;
      case "cursor-image":
        cursor = {
          image: { width: event.width, height: event.height, data: event.rgba },
          hotspotX: event.hotspotX,
          hotspotY: event.hotspotY,
        };
        viewOf(hovered)?.setCursor(cursor);
        return;
      case "drag-started":
        dragging ??= { files: event.files };
        dropping?.told?.([], false);
        dropping = null;
        // `release` tells of the button that drags.
        letGo(0);
        // It goes to whatever is under the pointer from here on.
        capturing?.view.releasePointer(capturing.pointerId);
        return;
      case "drag-ended":
        dragging = null;
        return;
      case "dropped": {
        const told = dropping?.told;
        dropping = null;
        told?.(pathsOf(event.list), event.own);
        return;
      }
      case "place-popup": {
        const { left, top } = rectOf(event.parent) ?? { left: 0, top: 0 };
        const { width, height } = event;
        const at = { left: left + event.x, top: top + event.y, width, height };
        const room = popupRoom(event.parent, at);
        server.placePopup(event.id, {
          x: Math.round(room.left - left),
          y: Math.round(room.top - top),
          width: Math.floor(room.width),
          height: Math.floor(room.height),
        });
        return;
      }
    }
    const top = toplevels.get(event.id);
    if (!top) return;
    // A sheet is part of its window.
    if (top.sheetOn && NOT_OF_A_SHEET.has(event.type)) return;
    if (!top.win && ASKED_OF_A_WINDOW.has(event.type)) {
      top.asked.push(event);
      return;
    }
    switch (event.type) {
      case "title": {
        top.title = event.title;
        // Until it says one, its window keeps the name it was given.
        if (event.title.trim())
          top.win?.setTitle(titleOf(top, options.identify(top.appId, top.pid)));
        return;
      }
      case "app-id":
        top.appId = event.appId;
        return;
      case "parent":
        top.parent = event.parent;
        belong();
        return;
      case "modal":
        // How it is shown is settled as it appears.
        top.modal = event.on;
        return;
      case "decoration":
        top.ownFrame = event.client;
        if (top.win) decorate(top, decorated(top));
        return;
      case "limits":
        top.limits = event;
        top.win?.setContentSizeLimits({
          minWidth: event.minWidth,
          minHeight: event.minHeight,
          maxWidth: event.maxWidth,
          maxHeight: event.maxHeight,
        });
        return;
      case "reach": {
        const { left, top: above, right, bottom } = event;
        top.reach = { left, top: above, right, bottom };
        top.win?.setInputMargins(top.reach);
        return;
      }
      case "zoned":
        zone(top, event);
        return;
      case "focus-requested":
        if (event.earned || isGranted(top.pid)) {
          top.win?.activate();
          if (granted?.pid === top.pid) withdraw();
        } else top.wished = performance.now();
        return;
      case "move":
      case "resize": {
        // A program slow to answer may ask once the button is up again:
        // nothing would end the move. And only for a press on that window: one
        // on another program's is not this one's to take.
        if (held?.id !== top.id || !top.win || top.fullscreen || host.frameState(top.win).maximized)
          return;
        if (event.type === "move") {
          host.beginDrag(top.win, held.pointerId, held.x, held.y);
          // The pointer is the desktop's now, its release too.
          letGo();
          return;
        }
        grab = {
          id: top.id,
          edges: event.edges,
          from: { ...pointer },
          start: top.win.frame(),
        };
        return;
      }
      case "maximize":
        if (!top.win || top.fullscreen || host.frameState(top.win).maximized === event.on) return;
        if (event.on) {
          host.maximize(top.win);
          if (top.clientDecorated && !host.isMorphing(top.win))
            tellSize(top, false, host.workingArea(top.win));
        } else host.unmaximize(top.win);
        tellState(top);
        return;
      case "fullscreen":
        fullscreen(top, event.on);
        return;
      case "minimize":
        if (top.win) host.minimize(top.win);
        return;
      case "window-menu": {
        const rect = top.surface?.clientRect();
        if (top.win && rect)
          options.windowMenu?.(top.win, { x: rect.left + event.x, y: rect.top + event.y });
        return;
      }
    }
  }

  function destroy(id: number) {
    inhibitors.delete(id);
    // Nothing more is heard of what was pressed on it.
    if (held?.id === id) letGo();
    const layer = layers.get(id);
    if (layer) {
      removeLayer(layer);
      return;
    }
    if (hovered === id) hovered = 0;
    if (dragIcon === id) dragIcon = 0;
    if (grab?.id === id) grab = null;
    const popup = popups.get(id);
    if (popup) {
      popups.delete(id);
      popup.view.dispose();
      return;
    }
    const top = toplevels.get(id);
    if (!top) return;
    toplevels.delete(id);
    clearQuestion();
    top.pace?.dispose();
    // A sheet on it is a window of its own from here on, if it stays.
    for (const child of toplevels.values()) if (child.sheetOn === id) loosen(child);
    tellCovered();
    top.destroying = true;
    clearTimeout(top.settle);
    top.stop();
    // What belonged to it is its own window's now.
    const children = [...toplevels.values()].filter((each) => each.parent === id);
    for (const child of children) child.parent = toplevels.has(top.parent) ? top.parent : 0;
    belong();
    if (top.closing !== undefined && performance.now() < top.closing) closeLeftOver(children);
    if (!top.win) return;
    const under = toplevels.get(top.sheetOn);
    const hadKeys = [top, under].some((each) => each?.win && host.frameState(each.win).active);
    if (hadKeys) awaitNext(top);
    host.setCloseAction(top.win, null);
    host.close(top.win);
    // The window under it has the keyboard again.
    if (!under?.win || !hadKeys) return;
    if (!host.frameState(under.win).active) under.win.activate();
    else {
      under.surface?.focus();
      if (!keyed) giveKeyboard(front(under).id);
    }
  }

  /** Surfaces taken down since something they asked for could not be done,
   *  until their programs let go of them. */
  const refused = new Set<number>();
  /** What went wrong last time too, and is in the log: a window that shows
   *  may ask for it with every frame. */
  const told = new Set<string>();
  /** Handles `event`. One that cannot be handled costs its surface, never the
   *  desktop and every other program with it. */
  function hear(event: WaylandServerEvent) {
    // A capture's number is its own.
    const id = "id" in event && event.type !== "capture" ? event.id : 0;
    if (refused.has(id)) {
      if (event.type === "destroyed") refused.delete(id);
      return;
    }
    const about = `"${event.type}" of surface ${String(id)}`;
    try {
      handle(event);
      if (told.size) told.delete(about);
    } catch (error) {
      if (!told.has(about)) console.error(`[linux-desktop] ${about}:`, error);
      told.add(about);
      // A window that shows stays: closing it would lose what is in it.
      if (!id || event.type === "destroyed" || toplevels.get(id)?.win) return;
      refused.add(id);
      try {
        server.close(id);
        destroy(id);
      } catch (again) {
        console.error(`[linux-desktop] surface ${String(id)} was not let go:`, again);
      }
    }
  }

  server.zone(options.free());
  return {
    pump() {
      if (disposed) return;
      server.dispatch();
      for (const event of server.events()) hear(event);
      tellOverlaid();
    },
    drew() {
      if (METERED) for (const top of toplevels.values()) measure(top);
    },
    press(route) {
      lastInput = performance.now();
      pressed = 0;
      asUser(route);
      const on = toplevels.get(windowOf(pressed));
      inputOf = on ? programOf(on) : 0;
      if (on) goesOn(on.pid);
      if (keyed && pressed !== keyed && layers.get(keyed)?.asked?.keys !== "always") giveKeys(0);
      if (popups.size) server.dismissPopups(pressed);
      // From the bare desktop of one monitor to another's.
      const had = layers.get(keyboardOf ?? 0);
      if (had && !had.asked && options.bare() && wallpaper() !== had) focusDesktop();
    },
    release(at, route) {
      asUser(route);
      if (!dragging || dropping) return;
      if (!programAt(at.x, at.y)) {
        // On the desktop, or on a window of its own.
        if (dragging.own) options.drop?.(at)(dragging.own, true);
        else if (dragging.files) {
          dropping = { told: options.drop?.(at) };
          server.dropHere();
          return;
        }
      }
      server.button(0, true);
    },
    letGo() {
      if (!dragging || dropping) return;
      server.leave();
      server.button(0, true);
    },
    moved(at, by) {
      pointer.x = at.x;
      pointer.y = at.y;
      if (by && hovered && !dragging && !grab) server.went(by.x, by.y);
      if (!dragging || dropping) return;
      const id = programAt(at.x, at.y);
      const rect = id ? rectOf(id) : null;
      if (rect) server.motion(id, at.x - rect.left, at.y - rect.top);
      else server.leave();
      const icon = popups.get(dragIcon);
      if (icon) place(icon);
    },
    lockChanged(locked) {
      if (locked === isLocked) return;
      isLocked = locked;
      server.shut(locked);
      if (!locked) server.activate(keyboardOf);
    },
    freePointer,
    covers: (x, y) => programAt(x, y) !== 0,
    dragging: () => dragging !== null,
    write(text) {
      server.write(text);
    },
    dragFiles(paths) {
      if (!paths.length || dragging) return false;
      dragging = { files: true, own: paths };
      server.dragFiles(paths.map((path) => `${pathToFileURL(path).href}\r\n`).join(""));
      return true;
    },
    flush() {
      server.flush();
    },
    key({ evdev, down, repeat, time, sign = "" }, route) {
      const hand = (forward: boolean) => {
        if (evdev <= 0) return;
        // It goes on and ends as it began, whatever opened or closed since:
        // written, nobody was told that it is down.
        if (!down) {
          if (!signs.delete(evdev)) server.key(evdev, false, forward, time);
          return;
        }
        if (repeat) {
          if (!forward) return;
          if (!signs.has(evdev)) server.repeat(evdev, time);
          else if (sign && signs.get(evdev) === keyboardOf) server.writeKey(evdev, sign);
          return;
        }
        signs.delete(evdev);
        if (forward && sign && server.writeKey(evdev, sign)) signs.set(evdev, keyboardOf);
        else server.key(evdev, true, forward, time);
      };
      if (down) lastInput = performance.now();
      unheard();
      if (keyed) {
        if (down) {
          inputOf = 0;
          if (!repeat) goesOn(0);
        }
        if (down && !repeat) freePointer();
        hand(true);
        return;
      }
      const before = mayHold;
      const to = [...toplevels.values()].find((top) => top.win && host.frameState(top.win).active);
      asUser(route);
      if (down) {
        inputOf = heard && to ? programOf(to) : 0;
        // (The key that opened something may still be held.)
        if (!repeat) goesOn(heard && to ? to.pid : 0);
      }
      // On the bare desktop its picture hears them too.
      const its = options.bare() && wallpaper() !== undefined;
      hand(heard || its);
      // A key of the desktop's own: what it opens is there to be pointed at,
      // unless that is a window.
      if (down && !repeat && !heard && mayHold === before) freePointer();
    },
    programs: () =>
      [...toplevels.values()].flatMap((top) => (top.win && top.app !== undefined ? [top.app] : [])),
    windows: () =>
      [...toplevels.values()].flatMap((top) =>
        top.win
          ? [
              {
                id: top.id,
                pid: top.pid,
                label: nameOf(top),
                own: isYores(top),
                child: ownerOf(top) !== null,
              },
            ]
          : [],
      ),
    close(id) {
      server.close(id);
    },
    focusedPid: () =>
      [...toplevels.values()].find((top) => top.win && host.frameState(top.win).active)?.pid ?? 0,
    openOver(asker, app) {
      if (!toplevels.get(asker)?.win) return () => {};
      askers.set(app, asker);
      return () => {
        if (askers.get(app) === asker) askers.delete(app);
      };
    },
    showAs(pid, as, screen) {
      const picture = { as, screen };
      pictures.set(pid, picture);
      return () => {
        if (pictures.get(pid) === picture) pictures.delete(pid);
      };
    },
    group(pid, title, place, covered) {
      for (const each of groups.keys())
        if (options.processAge?.(each) === null) groups.delete(each);
      const own = groups.get(pid) ?? new Map<string, Grouped>();
      groups.set(pid, own.set(title.trim(), { place, covered }));
      joinGroups();
    },
    seen(on) {
      if (on !== dark) return;
      dark = !on;
      for (const top of toplevels.values()) tellState(top);
    },
    displayChanged() {
      if (layers.size) arrange();
      tellOverlaid();
      server.zone(options.free());
    },
    keepsAwake() {
      for (const id of inhibitors) {
        const top = toplevels.get(id);
        if (top?.win ? host.isPresented(top.win) : layers.get(id)?.view != null)
          return { who: top ? nameOf(top) : "A program", why: "" };
      }
      return null;
    },
    askingPermission(pid) {
      const one = { pid };
      permissions.add(one);
      clearQuestion();
      return () => {
        permissions.delete(one);
        clearQuestion();
      };
    },
    opensInactive(pid, title) {
      const until = performance.now() + INACTIVE_MS;
      inactive = [...inactive, { pid, title: title.trim(), until }];
    },
    asksPermission: (root) =>
      permissions.size > 0 &&
      [...toplevels.values()].some(
        (top) =>
          top.win &&
          host.rootOf(top.win) === root &&
          [...permissions].some(({ pid }) => pid === top.pid),
      ),
    raise(pid, since) {
      if (pid <= 0 || (busy.at > since && busy.pid !== pid)) return;
      const now = performance.now();
      withdraw();
      granted = { pid, until: now + RAISE_MS };
      const latest = (of: (top: Toplevel) => number) =>
        [...toplevels.values()]
          .filter((top) => top.pid === pid && top.win)
          .reduce<Toplevel | null>((best, top) => (best && of(best) > of(top) ? best : top), null);
      const wished = latest((top) => top.wished ?? 0);
      // One from before that is not what it answers the user with.
      const at = wished?.wished ?? 0;
      if (at > since && now - at < WISH_MS) {
        wished?.win?.activate();
        withdraw();
        return;
      }
      choosing = setTimeout(() => {
        const used = latest((top) => top.fronted ?? 0);
        if ((used?.fronted ?? 0) >= now) return;
        isGuess = true;
        try {
          used?.win?.activate();
        } finally {
          isGuess = false;
        }
      }, CHOICE_MS);
    },
    dispose() {
      disposed = true;
      clearTimeout(choosing);
      if (holding) options.holdPointer(null);
      for (const id of [...popups.keys(), ...toplevels.keys(), ...layers.keys()]) destroy(id);
    },
  };
}

type ContentEvent = Extract<WaylandServerEvent, { type: "content" }>;
type MountContent = WaylandSize & Partial<Pick<ContentEvent, "geometry" | "buffer">>;
