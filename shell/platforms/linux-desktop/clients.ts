// Linux programs' windows on the desktop: each toplevel of the Wayland server
// is a window of Yore's window system, and each popup a surface over them.
// What a program asks (to move, to maximize, to come forward) the window
// system does, and what the user does to the window the program is told.
//
// Who draws a window's frame is the protocol's state alone: a program that
// says it draws its own (Yore's apps do, and GTK's) gets none from here, and
// every other one gets Yore's.
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  hideFromTaskbar,
  clientDrawsDecorations,
} from "../../../sdk/platform/vendors/wayland/map-policy.ts";
import { computeResizeGeometry } from "../../../sdk/platform/vendors/wayland/resize.ts";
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
  WaylandSurfaceView,
  WaylandWindow,
  WaylandWindowHost,
} from "../../../sdk/platform/vendors/wayland/contract.ts";
import type {
  WaylandServer,
  WaylandServerEvent,
  WaylandSize,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import type { ClientSurfaces } from "../../../sdk/platform/native/linux/wayland/surfaces.ts";

/** How long a size the desktop gave a window must hold before its program is
 *  told: a maximize passes through a dozen. */
const RESIZE_SETTLE_MS = 120;
/** Logical pixels a wheel's click scrolls, as the desktop counts them. */
const WHEEL_CLICK = 16;

/** What a program may ask of its window right after its first picture, while
 *  the desktop still makes the window. */
const ASKED_OF_A_WINDOW: ReadonlySet<WaylandServerEvent["type"]> = new Set([
  "focus-requested",
  "maximize",
  "fullscreen",
  "minimize",
]);

export interface ClientIdentity {
  /** The desktop's id for the app whose window it is. */
  readonly app: string;
  /** What the app is called, for a window that says no title. */
  readonly label: string;
}

export interface LinuxClientsOptions {
  readonly server: WaylandServer;
  readonly surfaces: Pick<ClientSurfaces, "claim" | "drawn">;
  readonly host: WaylandWindowHost;
  /** The whole display, the taskbar's part included. */
  display(): WaylandSize;
  /** The app a window with `appId`, of process `pid`, is one of. */
  identify(appId: string, pid: number): ClientIdentity;
  /** How long ago process `pid` started, in ms; null when nobody knows. */
  processAge?(pid: number): number | null;
  /** Files a program dragged were let go on the desktop; `own` when it is a
   *  Yore app. */
  dropped?(
    paths: readonly string[],
    at: { readonly x: number; readonly y: number },
    own: boolean,
  ): void;
  /** The titlebar's menu, asked for by a program that draws its own. */
  windowMenu?(win: WaylandWindow, at: { readonly x: number; readonly y: number }): void;
}

interface Toplevel extends WaylandReframeRecord<WaylandWindow> {
  readonly id: number;
  readonly pid: number;
  title: string;
  appId: string;
  parent: number;
  /** What the client said of its frame; null while it has not. */
  ownFrame: boolean | null;
  clientDecorated: boolean;
  limits: { minWidth: number; minHeight: number; maxWidth: number; maxHeight: number };
  surface: WaylandSurfaceView | null;
  mounting: boolean;
  /** What it asked of its window before that was made. */
  readonly asked: WaylandServerEvent[];
  bound: boolean;
  fullscreen: { readonly frame: WaylandRect; readonly maximized: boolean } | null;
  /** The state and size the program was last told. */
  told: string;
  toldSize: string;
  settle: ReturnType<typeof setTimeout> | undefined;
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
  bound: boolean;
}

/** A window following the pointer: a program asked, from a press on it, to be
 *  moved or resized. */
interface Grab {
  readonly id: number;
  readonly edges: number;
  readonly from: { readonly x: number; readonly y: number };
  readonly start: WaylandRect;
}

/** Chords the desktop keeps from programs: the window system's own family,
 *  and everything with the system key. */
export function desktopChord(sample: Pick<WaylandKeySample, "modifiers">): boolean {
  const { ctrl, alt, meta } = sample.modifiers;
  return meta || (ctrl && alt);
}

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

export interface LinuxClients {
  /** Handles what clients did since the last call. */
  pump(): void;
  /** Runs `route`, which hands a press to the desktop: menus it is outside of
   *  are then taken down. */
  press(route: () => void): void;
  /** Runs `route`, which hands a release at a place to the desktop: what is
   *  dragged is let go there when no program is under it. */
  release(at: { readonly x: number; readonly y: number }, route: () => void): void;
  /** The pointer moved: what is dragged goes with it. */
  moved(at: { readonly x: number; readonly y: number }): void;
  /** Whether a program's window, not its frame, is at a place. */
  covers(x: number, y: number): boolean;
  /** Whether something is dragged between programs. */
  dragging(): boolean;
  /** Drags files of the desktop's own on to programs. */
  dragFiles(paths: readonly string[]): boolean;
  /** Runs `route`, which hands a key to the desktop, and gives the key to the
   *  focused program when it was for it. */
  key(evdev: number, down: boolean, repeat: boolean, route: () => void): void;
  /** The apps with a window, by the ids the desktop knows them by. */
  programs(): readonly string[];
  /** The open windows and the processes they are of. */
  windows(): readonly { readonly window: WaylandWindow; readonly pid: number }[];
  /** The process of the active window; 0 when that is no client's. */
  focusedPid(): number;
  /** Until released, the windows program `app` opens belong to the window the
   *  user is in now: over it, without a taskbar button. */
  openOver(app: string): () => void;
  /** Brings process `pid`'s last window forward, and one it opens soon. */
  raise(pid: number): void;
  dispose(): void;
}

export function createLinuxClients(options: LinuxClientsOptions): LinuxClients {
  const { server, surfaces, host } = options;
  const toplevels = new Map<number, Toplevel>();
  /** The windows other programs open windows for, by those programs. */
  const askers = new Map<string, number>();
  const popups = new Map<number, Popup>();
  let disposed = false;
  let grab: Grab | null = null;
  let lastInput = 0;
  /** The program that may bring its next window forward. */
  let granted: { readonly pid: number; readonly until: number } | null = null;
  let pressed = 0;
  /** Something is dragged between programs, wherever the pointer goes:
   *  `files` it may leave here, `own` those of the desktop. */
  let dragging: { readonly files: boolean; readonly own?: readonly string[] } | null = null;
  /** Its picture, at the pointer. */
  let dragIcon = 0;
  let droppedAt: { readonly x: number; readonly y: number } | null = null;
  let heard = false;
  /** Where the pointer last was over a program's surface. */
  const pointer = { x: 0, y: 0 };
  let hovered = 0;
  let cursor: WaylandCursor = { name: "default" };

  const viewOf = (id: number): WaylandSurfaceView | WaylandPopupView | null =>
    toplevels.get(id)?.surface ?? popups.get(id)?.view ?? null;
  const rectOf = (id: number): WaylandRect | null =>
    toplevels.get(id)?.surface?.clientRect() ?? popups.get(id)?.rect ?? null;
  const resizing = (top: Toplevel): boolean =>
    (grab?.id === top.id && grab.edges !== 0) || (top.win !== null && host.isResizing(top.win));

  function bind(id: number, target: Toplevel | Popup, size: WaylandSize) {
    const view = viewOf(id);
    if (!view || target.bound) return;
    target.bound = true;
    surfaces.claim(id, () =>
      view.transfer(size.width, size.height, () => {
        if (!disposed && viewOf(id)) server.presented(id);
      }),
    );
  }

  /** The view that holds the pointer while a button is down on it. */
  let capturing: {
    readonly view: Pick<WaylandSurfaceView, "releasePointer">;
    readonly pointerId: number;
  } | null = null;

  /** Whether a button is down on a program's window. */
  let held = false;

  // --- input -----------------------------------------------------------------
  function follow(sample: WaylandPointerSample): boolean {
    if (!grab) return false;
    const top = toplevels.get(grab.id);
    if (!top?.win || sample.phase === "up" || sample.phase === "cancel") {
      const edges = grab.edges;
      grab = null;
      if (top?.win && edges) tellSize(top, false);
      return false;
    }
    if (sample.phase !== "move") return true;
    const dx = sample.clientX - grab.from.x;
    const dy = sample.clientY - grab.from.y;
    if (!grab.edges) {
      top.win.setFrame({ left: grab.start.left + dx, top: grab.start.top + dy });
      return true;
    }
    const { limits } = top;
    const next = computeResizeGeometry(
      { left: grab.start.left, top: grab.start.top, w: grab.start.width, h: grab.start.height },
      grab.edges,
      dx,
      dy,
      { w: limits.minWidth || 60, h: limits.minHeight || 60 },
      { w: limits.maxWidth, h: limits.maxHeight },
    );
    top.win.setFrame({ left: next.left, top: next.top, width: next.w, height: next.h });
    return true;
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
        held = true;
        capturing = { view, pointerId: sample.pointerId };
        focus?.();
        view.capturePointer(sample.pointerId);
      } else if (sample.phase === "up" || sample.phase === "cancel") {
        held = false;
        view.releasePointer(sample.pointerId);
      } else return;
      if (button >= 0 && button <= 4)
        server.button(button as 0 | 1 | 2 | 3 | 4, sample.phase !== "down");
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
  const decorated = (top: Toplevel, content?: ContentEvent): boolean =>
    top.ownFrame ??
    clientDrawsDecorations(null, content?.geometry, content?.buffer.width, content?.buffer.height);

  function tellSize(top: Toplevel, now: boolean, size?: WaylandSize) {
    const rect = size ?? top.surface?.clientRect();
    if (!rect) return;
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 1 || height < 1) return;
    const next = `${String(width)}x${String(height)}${now ? "~" : ""}`;
    if (next === top.toldSize) return;
    top.toldSize = next;
    server.resize(top.id, { width, height }, now);
  }

  /** Tells the program what its window is: maximized, covering the display,
   *  or where nobody can see it. */
  function tellState(top: Toplevel) {
    if (!top.win) return;
    const state = {
      maximized: host.frameState(top.win).maximized,
      fullscreen: top.fullscreen !== null,
      suspended: !host.isPresented(top.win),
    };
    const next = JSON.stringify(state);
    if (next === top.told) return;
    top.told = next;
    server.state(top.id, state);
  }

  async function mount(top: Toplevel, content: ContentEvent) {
    if (top.mounting || top.win) return;
    top.mounting = true;
    const identity = options.identify(top.appId, top.pid);
    top.clientDecorated = decorated(top, content);
    // One opened on behalf of another program's window is that window's dialog.
    const asker = askers.get(identity.app);
    if (!top.parent && asker !== undefined && toplevels.has(asker)) top.parent = asker;
    const title = top.title.trim();
    const mounted = await host.mountToplevel({
      app: identity.app,
      instanceKey: `wayland-${String(top.id)}`,
      title: title || identity.label,
      clientDecorated: top.clientDecorated,
      // A dialog belongs to its parent's button.
      hideFromTaskbar: hideFromTaskbar(title || identity.label) || top.parent !== 0,
      bodySize: { width: content.width, height: content.height },
    });
    top.mounting = false;
    const { window: win, surface } = mounted;
    if (disposed || toplevels.get(top.id) !== top) {
      surface.dispose();
      host.setCloseAction(win, null);
      host.close(win);
      return;
    }
    top.win = win;
    top.surface = surface;
    win.setContentSizeLimits(top.limits);
    const parent = toplevels.get(top.parent)?.win;
    if (parent) {
      const over = parent.frame();
      const own = win.frame();
      win.setFrame({
        left: Math.round(over.left + (over.width - own.width) / 2),
        top: Math.max(0, Math.round(over.top + (over.height - own.height) / 2)),
      });
    }
    wirePointer(top.id, surface, () => {
      surface.focus();
    });
    surface.onKey((sample) => {
      if (desktopChord(sample)) return false;
      heard = true;
      return true;
    });
    host.setCloseAction(win, () => {
      server.close(top.id);
    });
    const active = (on: boolean) => {
      if (on) {
        surface.focus();
        server.activate(top.id);
        return;
      }
      // Between two programs' windows the old one goes before the new one
      // comes: the keyboard is given up only when none has come.
      queueMicrotask(() => {
        if (disposed) return;
        for (const other of toplevels.values())
          if (other.win && host.frameState(other.win).active) return;
        server.activate(null);
      });
    };
    win.onActiveChange(active);
    if (host.frameState(win).active) active(true);
    win.onGeometrySettled(() => {
      clearTimeout(top.settle);
      if (!resizing(top)) tellSize(top, false);
      placePopups(top.id);
    });
    win.onContentResize((width, height) => {
      clearTimeout(top.settle);
      if (resizing(top)) {
        tellSize(top, true, { width, height });
        return;
      }
      top.settle = setTimeout(() => {
        const size = shellResizedBody(top, { width, height }, { isResizing: () => resizing(top) });
        if (!size || disposed) return;
        // A program that keeps its size answers with the picture it had: the
        // window goes back to that.
        top._framedSize = undefined;
        tellSize(top, false, size);
      }, RESIZE_SETTLE_MS);
    });
    top.stop = host.onPresentationChange(win, () => {
      tellState(top);
    });
    tellState(top);
    // It may have drawn again while its window was made.
    const size = { width: top._bufW ?? content.width, height: top._bufH ?? content.height };
    surface.setBacking(size.width, size.height);
    bind(top.id, top, size);
    surfaces.drawn(top.id, size);
    applySize(top, size);
    // A dialog takes the keyboard from its own window, never from another
    // program's.
    // So does the first window of a program the user started, if they did
    // nothing since; one that comes up later on its own waits to be picked.
    const first = [...toplevels.values()].every((each) => each === top || each.pid !== top.pid);
    const age = first && !parent ? (options.processAge?.(top.pid) ?? null) : null;
    if (
      (parent && host.frameState(parent).active) ||
      (granted?.pid === top.pid && performance.now() < granted.until) ||
      (age !== null && age < performance.now() - lastInput)
    )
      win.activate();
    for (const event of top.asked.splice(0)) handle(event);
  }

  function applySize(top: Toplevel, size: WaylandSize) {
    if (top.fullscreen) return;
    applyWaylandBodySize(top, size.width, size.height, {
      setBodySize: host.setBodySize,
      isMaximized: (win) => host.frameState(win).maximized,
      isResizing: () => resizing(top),
    });
  }

  function content(event: ContentEvent) {
    const size = { width: event.width, height: event.height };
    const top = toplevels.get(event.id);
    if (top) {
      top._bufW = size.width;
      top._bufH = size.height;
      if (!top.win || !top.surface) {
        void mount(top, event).catch((error: unknown) => {
          top.mounting = false;
          console.error("[linux-desktop] a program's window could not be made:", error);
        });
        return;
      }
      top.surface.setBacking(size.width, size.height);
      surfaces.drawn(event.id, size);
      const own = decorated(top, event);
      if (own !== top.clientDecorated) decorate(top, own);
      applySize(top, size);
      return;
    }
    let popup = popups.get(event.id);
    if (!popup) {
      const view = host.mountPopup({ stack: popups.size });
      popup = {
        id: event.id,
        view,
        parent: event.parent,
        dx: event.dx,
        dy: event.dy,
        size,
        rect: { left: 0, top: 0, width: 1, height: 1 },
        bound: false,
      };
      popups.set(event.id, popup);
      if (event.parent === DRAGGED) dragIcon = event.id;
      else wirePointer(event.id, view);
    }
    Object.assign(popup, { parent: event.parent, dx: event.dx, dy: event.dy, size });
    place(popup);
    bind(event.id, popup, size);
    surfaces.drawn(event.id, size);
  }

  function decorate(top: Toplevel, own: boolean) {
    top.clientDecorated = own;
    if (top.fullscreen) return;
    top.win?.setClientDecorated(own);
    top.surface?.setDragBlocked(own);
  }

  function fullscreen(top: Toplevel, on: boolean) {
    if (!top.win || !top.surface || on === (top.fullscreen !== null)) return;
    if (on) {
      top.fullscreen = { frame: top.win.frame(), maximized: host.frameState(top.win).maximized };
      if (top.fullscreen.maximized) host.unmaximize(top.win);
      top.win.setClientDecorated(true);
      top.surface.setDragBlocked(true);
      const area = options.display();
      top.win.setFrame({ left: 0, top: 0, width: area.width, height: area.height });
      tellSize(top, false, area);
    } else {
      const before = top.fullscreen;
      top.fullscreen = null;
      top.win.setClientDecorated(top.clientDecorated);
      top.surface.setDragBlocked(top.clientDecorated);
      if (before?.maximized) host.maximize(top.win);
      else if (before) top.win.setFrame(before.frame);
    }
    tellState(top);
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
    popup.view.place(popup.rect);
    placePopups(popup.id);
  }
  function placePopups(parent: number) {
    for (const popup of popups.values()) if (popup.parent === parent) place(popup);
  }

  // --- events ----------------------------------------------------------------
  function handle(event: WaylandServerEvent) {
    switch (event.type) {
      case "created":
        toplevels.set(event.id, {
          id: event.id,
          pid: event.pid,
          title: "",
          appId: "",
          parent: 0,
          ownFrame: null,
          clientDecorated: false,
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
      case "content":
        content(event);
        return;
      case "drawn": {
        const top = toplevels.get(event.id);
        const popup = popups.get(event.id);
        if (top?.surface && top._bufW !== undefined && top._bufH !== undefined)
          surfaces.drawn(event.id, { width: top._bufW, height: top._bufH });
        else if (popup) surfaces.drawn(event.id, popup.size);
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
        droppedAt = null;
        // It goes to whatever is under the pointer from here on.
        capturing?.view.releasePointer(capturing.pointerId);
        return;
      case "drag-ended":
        dragging = null;
        return;
      case "dropped": {
        const at = droppedAt;
        droppedAt = null;
        const paths = pathsOf(event.list);
        if (at && paths.length) options.dropped?.(paths, at, event.own);
        return;
      }
      case "place-popup": {
        const parent = rectOf(event.parent);
        const area = options.display();
        server.placePopup(event.id, {
          x: Math.round(-(parent?.left ?? 0)),
          y: Math.round(-(parent?.top ?? 0)),
          width: area.width,
          height: area.height,
        });
        return;
      }
    }
    const top = toplevels.get(event.id);
    if (!top) return;
    if (!top.win && ASKED_OF_A_WINDOW.has(event.type)) {
      top.asked.push(event);
      return;
    }
    switch (event.type) {
      case "title": {
        top.title = event.title;
        const title = event.title.trim();
        if (title) top.win?.setTitle(title);
        return;
      }
      case "app-id":
        top.appId = event.appId;
        return;
      case "parent":
        top.parent = event.parent;
        if (top.win) host.setTaskButtonHidden(top.win, event.parent !== 0);
        return;
      case "decoration":
        top.ownFrame = event.client;
        if (top.win) decorate(top, event.client);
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
      case "focus-requested":
        top.win?.activate();
        return;
      case "move":
      case "resize": {
        // A program slow to answer may ask once the button is up again:
        // nothing would end the move.
        if (!held || !top.win || top.fullscreen || host.frameState(top.win).maximized) return;
        grab = {
          id: top.id,
          edges: event.type === "resize" ? event.edges : 0,
          from: { ...pointer },
          start: top.win.frame(),
        };
        return;
      }
      case "maximize":
        if (!top.win || top.fullscreen || host.frameState(top.win).maximized === event.on) return;
        if (event.on) {
          host.maximize(top.win);
          if (top.clientDecorated) tellSize(top, false, host.workingArea(top.win));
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
    top.destroying = true;
    clearTimeout(top.settle);
    top.stop();
    if (!top.win) return;
    host.setCloseAction(top.win, null);
    host.close(top.win);
  }

  return {
    pump() {
      if (disposed) return;
      server.dispatch();
      for (const event of server.events()) handle(event);
    },
    press(route) {
      lastInput = performance.now();
      pressed = 0;
      route();
      if (popups.size) server.dismissPopups(pressed);
    },
    release(at, route) {
      route();
      if (!dragging || droppedAt) return;
      if (!programAt(at.x, at.y)) {
        // On the desktop, or on a window of its own.
        if (dragging.own) options.dropped?.(dragging.own, at, true);
        else if (dragging.files) {
          droppedAt = at;
          server.dropHere();
          return;
        }
      }
      server.button(0, true);
    },
    moved(at) {
      pointer.x = at.x;
      pointer.y = at.y;
      if (!dragging || droppedAt) return;
      const id = programAt(at.x, at.y);
      const rect = id ? rectOf(id) : null;
      if (rect) server.motion(id, at.x - rect.left, at.y - rect.top);
      else server.leave();
      const icon = popups.get(dragIcon);
      if (icon) place(icon);
    },
    covers: (x, y) => programAt(x, y) !== 0,
    dragging: () => dragging !== null,
    dragFiles(paths) {
      if (!paths.length || dragging) return false;
      dragging = { files: true, own: paths };
      server.dragFiles(paths.map((path) => `${pathToFileURL(path).href}\r\n`).join(""));
      return true;
    },
    key(evdev, down, repeat, route) {
      if (down) lastInput = performance.now();
      heard = false;
      route();
      if (!repeat && evdev > 0) server.key(evdev, down, heard);
    },
    programs: () =>
      [...toplevels.values()].flatMap((top) =>
        top.win ? [options.identify(top.appId, top.pid).app] : [],
      ),
    windows: () =>
      [...toplevels.values()].flatMap((top) =>
        top.win ? [{ window: top.win, pid: top.pid }] : [],
      ),
    focusedPid: () =>
      [...toplevels.values()].find((top) => top.win && host.frameState(top.win).active)?.pid ?? 0,
    openOver(app) {
      const asker = [...toplevels.values()].find(
        (top) => top.win && host.frameState(top.win).active,
      )?.id;
      if (asker === undefined) return () => {};
      askers.set(app, asker);
      return () => {
        if (askers.get(app) === asker) askers.delete(app);
      };
    },
    raise(pid) {
      if (pid <= 0) return;
      granted = { pid, until: performance.now() + RAISE_MS };
      const own = [...toplevels.values()].filter((top) => top.pid === pid && top.win);
      own.at(-1)?.win?.activate();
    },
    dispose() {
      disposed = true;
      for (const id of [...popups.keys(), ...toplevels.keys()]) destroy(id);
    },
  };
}

type ContentEvent = Extract<WaylandServerEvent, { type: "content" }>;
