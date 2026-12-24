// A recording stand-in for the native Skia app (`createApp`): its OS windows
// remember what they were told, and a test pushes the events the OS would
// send. For host tests on a machine with no window server.

import { NativeSkiaGeometryChanged } from "../skia/objects.ts";
import type {
  NativeCursor,
  NativeHitRegion,
  NativeScreenRect,
  NativeSkiaApp,
  NativeSkiaAppEvent,
  NativeSkiaStatus,
  NativeSkiaWindow,
  NativeSkiaWindowOptions,
  NativeWindowFrame,
} from "../skia/objects.ts";
import type { SkiaTarget } from "../../renderer/skia-renderer-core.ts";

/** The display's usable area every recorded window reports. */
export const USABLE = { x: 0, y: 25, width: 1440, height: 875 } as const;

/** One recorded OS window. */
export class FakeOsWindow {
  readonly ops: string[] = [];
  rect: NativeScreenRect;
  regions: readonly NativeHitRegion[] = [];
  title = "";
  revision = 1;
  disposed = false;
  /** Shown and not minimized: off screen, the OS has no drawable to present
   *  into (`present()` answers false), as on macOS. */
  onScreen = false;
  /** A minimize leaves the window on screen, as macOS does while its
   *  animation shrinks the window's pixels into the Dock, until the test
   *  takes it off (`onScreen = false`). */
  minimizeAnimates = false;
  /** An animated rect waits for the test to step it (`osStep`), as the OS
   *  takes a window to a zoomed frame over a moment. */
  rectAnimates = false;
  /** Where an animated rect is going, until its last step. */
  animatingTo: NativeScreenRect | null = null;
  /** Frames presented, or attempted while off screen. */
  presents = 0;
  /** On screen, but the OS has no drawable to give (a present answers
   *  false), as when a Metal layer's drawables run out. */
  noDrawable = false;
  /** Frames the GPU still holds, as a test sets it (2: backpressure). */
  inFlight = 0;
  /** What its display link was asked (`frameRate`), in order, and whether
   *  it has one (false: an OS without view display links). */
  readonly frameRates: string[] = [];
  linkable = false;
  /** Its link's newest tick, its newest commit and its newest frame shown
   *  (`frameTick`), as a test sets them. */
  tick: NativeWindowFrame = {
    vsync: 0,
    target: 0,
    committed: 0,
    held: false,
    shown: { committed: 0, vsync: 0, at: 0, before: 0 },
  };
  /** Its output texture: the surface every frame of a geometry revision
   *  draws on, and whether it holds the last frame presented. */
  private output: {
    readonly surface: ReturnType<SkiaTarget["kit"]["MakeSurface"]> & object;
    readonly revision: number;
    complete: boolean;
  } | null = null;
  /** The display it is on (a test moves it to another). */
  display: { bounds: NativeScreenRect; usable: NativeScreenRect; scale: number } = {
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    usable: USABLE,
    scale: 1,
  };
  /** Whether text input was last started (`textInput`) in it, and where
   *  (the IME's area, in the window's points). */
  textInputActive = false;
  textInputRect: { left: number; top: number; width: number; height: number } | null = null;
  /** Its backing scale: points to pixels (a display's). */
  scale = 1;
  /** The accessibility tree last published to it (JSON, "" when cleared),
   *  and how VoiceOver asks for an element's frame. */
  accessibility = "";
  accessibleFrame:
    | ((
        root: number,
        widget: number,
      ) => { left: number; top: number; width: number; height: number } | null)
    | null = null;
  /** The field VoiceOver was last told it edits (null: none). */
  textAccessibility: unknown = null;
  /** The documents printed through it, and what its print panel answers. */
  readonly prints: { pdf: Uint8Array; title: string; landscape: boolean }[] = [];
  printStatus: "pending" | "printed" | "cancelled" = "printed";
  /** What `setParent` last made it: above `parent`, blocking its input
   *  when `modal`. */
  parented: { parent: NativeSkiaWindow | null; modal: boolean } | null = null;
  constructor(
    readonly options: NativeSkiaWindowOptions,
    private readonly kit: SkiaTarget["kit"],
    /** What the OS does as the window is asked to take the keyboard, shows
     *  and goes: the key window moves (a popup menu takes it as it shows,
     *  and gives it back to its parent as it goes). */
    private readonly os: {
      focused(window: FakeOsWindow): void;
      shown(window: FakeOsWindow): void;
      disposed(window: FakeOsWindow): void;
      /** The pasteboard every window reads and writes. */
      clipboard?: { text: string | null };
    } = { focused() {}, shown() {}, disposed() {} },
  ) {
    // A popup's place is in its parent's coordinates, from its offset.
    this.rect = options.offset
      ? { ...options.offset, width: options.width, height: options.height }
      : { x: 200, y: 200, width: options.width, height: options.height };
  }
  status(): NativeSkiaStatus {
    const { width, height } = this.rect;
    return {
      geometry: {
        geometry: { width, height, scale: this.scale },
        surfacePixels: {
          width: Math.ceil(width * this.scale),
          height: Math.ceil(height * this.scale),
        },
      },
      revision: this.revision,
      submitted: 0,
      completed: 0,
      inFlight: this.inFlight,
      presentedAt: 0,
      presentedFrame: 0,
      nativeNow: 0,
      dark: false,
      reducedMotion: true,
      hidden: !this.onScreen,
      focused: false,
    };
  }
  /** The OS resized the window (the user, or a zoom). */
  osResize(width: number, height: number) {
    this.rect = { ...this.rect, width, height };
    this.revision++;
  }
  /** One step of an animated rect: the window is `part` of the way (0 to 1)
   *  from where it was asked to where it is going. */
  osStep(from: NativeScreenRect, part: number) {
    const to = this.animatingTo;
    if (!to) throw new Error("No animated rect");
    const at = (a: number, b: number) => Math.round(a + (b - a) * part);
    this.rect = {
      x: at(from.x, to.x),
      y: at(from.y, to.y),
      width: at(from.width, to.width),
      height: at(from.height, to.height),
    };
    this.revision++;
    if (part >= 1) this.animatingTo = null;
  }
  /** The window moved to a display of another scale: its pixel size, and so
   *  its geometry revision, changes (SDL's display-scale and pixel-size
   *  events). */
  osRescale(scale: number) {
    this.scale = scale;
    this.display = { ...this.display, scale };
    this.revision++;
  }
  /** Like the real wrapper: a closed window refuses its peers. */
  private alive() {
    if (this.disposed) throw new Error("Native window disposed");
  }
  window(): NativeSkiaWindow {
    const op = (name: string, onScreen?: boolean) => () => {
      this.ops.push(name);
      if (onScreen !== undefined) this.onScreen = onScreen;
    };
    const fake: Partial<NativeSkiaWindow> = {
      poll: () => {
        if (this.disposed) throw new Error("Native window disposed");
        return this.status();
      },
      // Like the real window's output texture (metal.mm MetalHost::
      // outputMode, every app window's default): one surface a geometry
      // revision, at buffer age 1 once a present left a whole frame on it.
      acquireFrame: (geometry) => {
        this.alive();
        // As the host: a frame of a size the window no longer has is refused.
        const now = this.status().geometry;
        if (
          geometry.surfacePixels.width !== now.surfacePixels.width ||
          geometry.surfacePixels.height !== now.surfacePixels.height ||
          geometry.geometry.scale !== now.geometry.scale
        )
          throw new NativeSkiaGeometryChanged("Native frame geometry changed before acquisition");
        let output = this.output;
        if (!output || output.revision !== this.revision) {
          output?.surface.dispose();
          this.output = null;
          const surface = this.kit.MakeSurface(
            geometry.surfacePixels.width,
            geometry.surfacePixels.height,
          );
          if (!surface) throw new Error("no surface");
          output = { surface, revision: this.revision, complete: false };
          this.output = output;
        }
        const frame = output;
        // As the host: the age says only whether a present completed on
        // it. A frame drawn and released unpresented leaves it 1; the
        // renderer knows its own frame did not finish.
        const bufferAge: 0 | 1 = frame.complete ? 1 : 0;
        return {
          id: 0,
          surface: frame.surface,
          bufferAge,
          retained: true,
          present: () => {
            this.presents++;
            frame.complete = true;
            return this.onScreen && !this.noDrawable;
          },
          release: () => {},
        };
      },
      capture: () => {},
      relativeMouse: (on) => {
        this.alive();
        this.ops.push(`relative ${String(on)}`);
      },
      textInput: (rect, active = rect !== null) => {
        this.textInputActive = active;
        this.textInputRect = rect ? { ...rect } : null;
      },
      accessibilityTree: (json) => {
        this.alive();
        this.accessibility = json;
      },
      accessibilityWanted: () => 1,
      accessibilityTreeFrames: (frame) => {
        this.alive();
        this.accessibleFrame = frame;
      },
      textAccessibility: (snapshot) => {
        this.alive();
        this.textAccessibility = snapshot;
      },
      textAccessibilityGeometry: () => {
        this.alive();
      },
      printPdf: (pdf, options) => {
        this.alive();
        this.prints.push({ pdf, title: options.title, landscape: options.landscape });
      },
      printStatus: () => this.printStatus,
      readClipboardText: () => this.os.clipboard?.text ?? null,
      writeClipboardText: (text) => {
        if (this.os.clipboard) this.os.clipboard.text = text;
        return true;
      },
      readClipboardHtml: () => null,
      setHitRegions: (regions) => {
        this.regions = regions;
      },
      frameRate: (rate) => {
        this.frameRates.push(rate);
        return this.linkable;
      },
      frameTick: () => ({ ...this.tick }),
      minimize: () => {
        op("minimize", this.minimizeAnimates ? undefined : false)();
      },
      maximize: op("maximize"),
      restore: op("restore", true),
      fullScreen: (on) => {
        op(on ? "full screen" : "no full screen")();
      },
      raise: op("raise"),
      show: () => {
        op("show", true)();
        this.os.shown(this);
      },
      hide: op("hide", false),
      focus: () => {
        this.ops.push("focus");
        this.os.focused(this);
      },
      setRect: (rect) => {
        this.ops.push(
          `rect ${String(rect.x)},${String(rect.y)} ${String(rect.width)}x${String(rect.height)}`,
        );
        if (rect.width !== this.rect.width || rect.height !== this.rect.height) this.revision++;
        this.rect = rect;
        // A rect asked for while the OS animates ends the animation there.
        this.animatingTo = null;
      },
      // The recording OS has no time: an animated rect lands at once, unless
      // the test steps it.
      animateRect: (rect) => {
        this.ops.push(
          `animate rect ${String(rect.x)},${String(rect.y)} ${String(rect.width)}x${String(rect.height)}`,
        );
        if (this.rectAnimates) {
          this.animatingTo = rect;
          return;
        }
        if (rect.width !== this.rect.width || rect.height !== this.rect.height) this.revision++;
        this.rect = rect;
      },
      setParent: (parent, modal) => {
        this.ops.push(modal ? "parent modal" : parent ? "parent" : "unparent");
        this.parented = { parent, modal };
      },
      setTitle: (title) => {
        this.title = title;
      },
      screenRect: () => this.rect,
      displayBounds: () => this.display,
      dispose: () => {
        if (this.disposed) return;
        this.disposed = true;
        this.output?.surface.dispose();
        this.output = null;
        this.os.disposed(this);
      },
    };
    // Only what the host and the renderer call is recorded.
    return fake as NativeSkiaWindow;
  }
}

/** A recording native app whose frames are `kit` raster surfaces. */
export function recordingNativeApp(kit: SkiaTarget["kit"]) {
  const windows: FakeOsWindow[] = [];
  const handles = new Map<NativeSkiaWindow, FakeOsWindow>();
  const queue: NativeSkiaAppEvent[] = [];
  let key: FakeOsWindow | null = null;
  /** What the app reports of macOS (dark mode, reduced motion, frontmost). */
  const appStatus = { dark: false, reducedMotion: true, active: true };
  /** Every cursor the app was asked to show, in order. */
  const cursors: NativeCursor[] = [];
  /** Every answer to a terminate request (app event 37), in order. */
  const terminateReplies: boolean[] = [];
  /** Every menu bar description the app was given (JSON), in order. */
  const menus: string[] = [];
  const handleOf = (fake: FakeOsWindow) => {
    for (const [handle, each] of handles) if (each === fake) return handle;
    throw new Error("unknown fake window");
  };
  /** The OS reports `kind` for `fake` (null: app-wide). */
  const push = (
    fake: FakeOsWindow | null,
    kind: number,
    fields: Record<number, number> = {},
    text = "",
  ) => {
    const values = new Float64Array(16);
    values[0] = kind;
    for (const [index, value] of Object.entries(fields)) values[Number(index)] = value;
    queue.push({ values, text, window: fake ? handleOf(fake) : null });
  };
  // Like the OS, a focus request takes the key window from the one that had
  // it: focus lost there, then focus gained here.
  const focused = (fake: FakeOsWindow) => {
    if (key === fake) return;
    if (key && !key.disposed) push(key, 10);
    key = fake;
    push(fake, 11);
  };
  /** The pasteboard: what the app last copied. */
  const clipboard: { text: string | null } = { text: null };
  const os = {
    clipboard,
    focused,
    // A popup menu takes the keyboard as it shows (SDL_WINDOW_POPUP_MENU),
    // unless it was made not to.
    shown(fake: FakeOsWindow) {
      if (fake.options.kind === "menu" && fake.options.takesKeyboard !== false) focused(fake);
    },
    // ...and gives it back to its parent as it goes. A window's children
    // (popups, and windows parented with setParent) close with it, as SDL
    // closes them.
    disposed(fake: FakeOsWindow) {
      const handle = handleOf(fake);
      for (const child of windows)
        if (
          !child.disposed &&
          (child.options.parent === handle || child.parented?.parent === handle)
        )
          child.window().dispose();
      const parent = fake.options.parent && handles.get(fake.options.parent);
      // What waits for it goes with it, but a popup's keys and text go to its
      // parent (yore-native's `closed_popup.rs`).
      const { kind } = fake.options;
      const isPopup = kind === "menu" || kind === "tooltip";
      const heir = isPopup && parent && !parent.disposed ? fake.options.parent : undefined;
      const waiting = queue.splice(0);
      for (const event of waiting)
        if (event.window !== handle) queue.push(event);
        else if (heir && [6, 7, 8, 9].includes(event.values[0] ?? 0))
          queue.push({ ...event, window: heir });
      if (key !== fake) return;
      key = null;
      if (parent && !parent.disposed) focused(parent);
    },
  };
  const app: NativeSkiaApp = {
    createWindow(options) {
      const fake = new FakeOsWindow(options, kit, os);
      const handle = fake.window();
      windows.push(fake);
      handles.set(handle, fake);
      return handle;
    },
    events: () => queue.splice(0),
    pending: () => queue.length,
    vsyncs: () => [],
    presents: () => [],
    mediaNow: () => performance.now(),
    installLoopWait: () => {
      throw new Error("the recording app has no native idle wait");
    },
    frame: () => ({ generation: 0, vsync: 0, target: 0, held: false }),
    status: () => ({ ...appStatus }),
    setCursor: (cursor) => {
      cursors.push(cursor);
      return true;
    },
    replyTerminate: (allow) => {
      terminateReplies.push(allow);
      return 1;
    },
    setMenu: (description) => {
      menus.push(description);
    },
    dispose() {},
  };
  return {
    app,
    /** What `app.status()` answers: a test switches macOS to dark mode. */
    appStatus,
    cursors,
    terminateReplies,
    menus,
    clipboard,
    windows,
    handleOf,
    push,
    /** The window that has the keyboard. */
    key: () => key,
    /** Makes `fake` the key window, as a click on it would. */
    focus(fake: FakeOsWindow) {
      focused(fake);
    },
  };
}
