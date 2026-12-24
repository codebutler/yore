// The desktop's Wayland server (yore-native's src/linux/server/), behind the
// C calls `ys_wl_*` of the native library. It speaks the protocols; the
// desktop decides everything about windows, and is told what clients did as
// values. Coordinates are logical pixels from the corner of a surface's
// window geometry.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  ys_wl_start: { args: ["i32", "i32", "f64", "buffer", "buffer_length"], returns: "i32" },
  ys_wl_stop: { args: [], returns: "i32" },
  ys_wl_dispatch: { args: [], returns: "i32" },
  ys_wl_event: { args: ["buffer", "buffer_length", "buffer", "buffer_length"], returns: "i32" },
  ys_wl_command: { args: ["i32", "u32", "f64", "f64", "f64", "f64"], returns: "i32" },
  ys_wl_layers: { args: ["u32", "i32", "buffer", "buffer_length"], returns: "i32" },
  ys_wl_image: { args: ["u32", "u32", "i32"], returns: "u32" },
  ys_wl_activation_token: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_wl_x11: { args: [], returns: "i32" },
  ys_wl_software: { args: [], returns: "i32" },
  ys_wl_x11_speaker: { args: [], returns: "i32" },
  ys_wl_drag: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_wl_write: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_wl_write_key: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_wl_exported: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_wl_captured: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_wl_copy_next: {
    args: ["buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  ys_wl_clipboard: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_wl_paste: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_error: { args: [], returns: "cstring" },
} as const;

type Buffer = Uint8Array | Float64Array;
interface Calls {
  ys_wl_start(width: number, height: number, scale: number, name: Buffer, bytes: Buffer): number;
  ys_wl_stop(): number;
  ys_wl_dispatch(): number;
  ys_wl_event(values: Buffer, bytes: Buffer, text: Buffer, length: Buffer): number;
  ys_wl_command(op: number, id: number, a: number, b: number, c: number, d: number): number;
  ys_wl_layers(id: number, take: number, rows: Buffer, bytes: Buffer): number;
  ys_wl_image(host: number, picture: number, opaque: number): number;
  ys_wl_activation_token(out: Buffer, bytes: Buffer): number;
  ys_wl_x11(): number;
  ys_wl_software(): number;
  ys_wl_x11_speaker(): number;
  ys_wl_drag(list: Buffer, bytes: Buffer): number;
  ys_wl_write(text: Buffer, bytes: Buffer): number;
  ys_wl_write_key(evdev: number, text: Buffer, bytes: Buffer): number;
  ys_wl_exported(handle: Buffer, bytes: Buffer): number;
  ys_wl_captured(id: number, pixels: Buffer, bytes: Buffer): number;
  ys_wl_copy_next(mime: Buffer, mimeBytes: Buffer, data: Buffer, bytes: Buffer): number;
  ys_wl_clipboard(out: Buffer, bytes: Buffer): number;
  ys_wl_paste(mime: Buffer, bytes: Buffer): number;
  ys_error(): unknown;
}

export interface WaylandSize {
  readonly width: number;
  readonly height: number;
}

export interface WaylandHold {
  /** The pointer stays where it is; else it stays in `area`. */
  readonly locked: boolean;
  /** In the window's coordinates. */
  readonly area: { readonly x: number; readonly y: number } & WaylandSize;
}

/** What a client did. `id` names one of its windows or popups. */
export type WaylandServerEvent =
  /** A toplevel that has something to show; its content follows. */
  | { readonly type: "created"; readonly id: number; readonly client: number; readonly pid: number }
  | ({
      readonly type: "content";
      readonly id: number;
      /** A popup's parent (0: a toplevel; -1: what shows at the pointer while
       *  something is dragged) and place in it. */
      readonly parent: number;
      readonly dx: number;
      readonly dy: number;
      /** The window geometry in the whole buffer: a client's own shadow is
       *  what the buffer has around it. */
      readonly geometry: { x: number; y: number; width: number; height: number };
      readonly buffer: WaylandSize;
    } & WaylandSize)
  | { readonly type: "title"; readonly id: number; readonly title: string }
  | { readonly type: "app-id"; readonly id: number; readonly appId: string }
  /** `earned`: in answer to what the user did in the program, or with a token
   *  of who started it. Otherwise it only says which window it would have there. */
  | { readonly type: "focus-requested"; readonly id: number; readonly earned: boolean }
  | { readonly type: "decoration"; readonly id: number; readonly client: boolean }
  | { readonly type: "move"; readonly id: number }
  | { readonly type: "resize"; readonly id: number; readonly edges: number }
  | { readonly type: "maximize"; readonly id: number; readonly on: boolean }
  | { readonly type: "fullscreen"; readonly id: number; readonly on: boolean }
  | { readonly type: "minimize"; readonly id: number }
  | {
      readonly type: "limits";
      readonly id: number;
      readonly minWidth: number;
      readonly minHeight: number;
      readonly maxWidth: number;
      readonly maxHeight: number;
    }
  | {
      /** How far past each side of its window a program takes the pointer. */
      readonly type: "reach";
      readonly id: number;
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    }
  | { readonly type: "destroyed"; readonly id: number }
  /** A program has the pointer: locked in place, or confined to `area` of
   *  window `id`; null: it is free again. */
  | { readonly type: "pointer-held"; readonly id: number; readonly hold: WaylandHold | null }
  | { readonly type: "cursor"; readonly name: string }
  | ({
      readonly type: "cursor-image";
      readonly hotspotX: number;
      readonly hotspotY: number;
      readonly rgba: Uint8ClampedArray;
    } & WaylandSize)
  /** The surface has a new picture of the size it had. */
  | { readonly type: "drawn"; readonly id: number }
  /** A popup is to be placed (`placePopup`); `x`, `y` and its size: where in
   *  its parent it would go if there were room everywhere. */
  | {
      readonly type: "place-popup";
      readonly id: number;
      readonly parent: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: "window-menu"; readonly id: number; readonly x: number; readonly y: number }
  | { readonly type: "parent"; readonly id: number; readonly parent: number }
  /** Its program wants it at a place in the room windows have (`zone`), and
   *  is told where it is from then on (`zoned`). */
  | { readonly type: "zoned"; readonly id: number; readonly x: number; readonly y: number }
  /** Its parent waits for the dialog it is. */
  | { readonly type: "modal"; readonly id: number; readonly on: boolean }
  /** Something is dragged, by a program or from the desktop; `files` when it
   *  is files that may be let go here. */
  | { readonly type: "drag-started"; readonly files: boolean }
  | { readonly type: "drag-ended"; readonly taken: boolean }
  /** Files let go on the desktop (`dropHere`), as a `text/uri-list`; `own`
   *  when a Yore app dragged them. */
  | { readonly type: "dropped"; readonly list: string; readonly own: boolean }
  /** A panel, a launcher or a wallpaper asks for a place outside any window;
   *  its content follows once it has a size (`resize`). */
  | ({ readonly type: "layer"; readonly id: number; readonly pid: number } & LayerRequest)
  /** The screen is to stay on while window `id` shows, or no more. */
  | { readonly type: "inhibit"; readonly id: number; readonly on: boolean }
  /** A program wants picture `id` of the screen: answer with `captured`. */
  | ({ readonly type: "capture"; readonly id: number } & CaptureRequest)
  /** A program copied something that can be pasted as `types` (none: it
   *  cleared the clipboard); null when the program left with it. */
  | { readonly type: "copied"; readonly types: readonly string[] | null };

/** A picture of the screen a program asks for (`zwlr_screencopy_v1`). */
export interface CaptureRequest {
  /** Which part, in the screen's pixels. */
  readonly area: { x: number; y: number; width: number; height: number };
  readonly pointer: boolean;
  /** It waits for the screen to change. */
  readonly changed: boolean;
}

/** What a surface outside any window asks (`zwlr_layer_shell_v1`). */
export interface LayerRequest {
  readonly level: "background" | "bottom" | "top" | "overlay";
  /** The edges of the screen it holds on to. */
  readonly edges: {
    readonly top: boolean;
    readonly bottom: boolean;
    readonly left: boolean;
    readonly right: boolean;
  };
  /** The room it keeps for itself at its edge; -1: it goes under others'. */
  readonly zone: number;
  readonly margin: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly keys: "none" | "always" | "pressed";
  /** 0 on an axis it leaves to the desktop. */
  readonly size: WaylandSize;
}

const LEVELS = ["background", "bottom", "top", "overlay"] as const;
const LAYER_KEYS = ["none", "always", "pressed"] as const;

/** One picture of a surface: a part of a client's buffer, and where on the
 *  surface it shows. */
export interface WaylandLayer {
  readonly picture: number;
  readonly opaque: boolean;
  readonly size: WaylandSize;
  readonly from: { x: number; y: number; width: number; height: number };
  readonly to: { x: number; y: number; width: number; height: number };
  /** The part of the picture that changed since the surface was last taken, in
   *  its pixels. */
  readonly news: { x: number; y: number; width: number; height: number };
}

export interface WaylandServer {
  /** What clients find it by (`$WAYLAND_DISPLAY`). */
  readonly socket: string;
  /** Reads what clients sent, and sends what is waiting for them; how many
   *  events there are. */
  dispatch(): number;
  events(): WaylandServerEvent[];
  motion(id: number, x: number, y: number): void;
  /** The mouse went this far, whether or not the pointer could follow. */
  went(dx: number, dy: number): void;
  /** The one window that may hold the pointer when its program asks
   *  ("pointer-held"); 0: none, and one that has it loses it now. */
  allowHold(id: number): void;
  button(button: 0 | 1 | 2 | 3 | 4, released: boolean): void;
  leave(): void;
  /** `steps` in 120ths of a wheel's click; none for a touchpad. */
  axis(dx: number, dy: number, stepsX?: number, stepsY?: number): void;
  /** Every key of the session, by its evdev code; `forward` gives it to the
   *  focused client. `time` is when it was typed, as its event says. */
  key(evdev: number, down: boolean, forward: boolean, time: number): void;
  /** The key is held on: for a client that leaves the repeating to us. */
  repeat(evdev: number, time: number): void;
  /** Whoever holds a key lets go of it, though it may still be down. */
  letGo(): void;
  activate(id: number | null): void;
  /** Takes the keyboard from everyone, and gives it to nobody that asks, while
   *  the screen is locked. Once it is open, `activate` says whose it is. */
  shut(shut: boolean): void;
  /** Null lets the client choose. */
  resize(id: number, size: WaylandSize | null, resizing?: boolean): void;
  state(
    id: number,
    state: {
      readonly maximized: boolean;
      readonly fullscreen: boolean;
      readonly suspended: boolean;
    },
  ): void;
  close(id: number): void;
  /** The surface's last picture was shown: its client may draw the next. */
  presented(id: number): void;
  /** Places a popup in `room`, a part of its parent's coordinates. */
  placePopup(id: number, room: { x: number; y: number; width: number; height: number }): void;
  /** The room windows have, for programs that place their own. */
  zone(size: WaylandSize): void;
  /** Where the window that asked to be placed is in it, and how thick the
   *  desktop's frame around it. */
  zoned(
    id: number,
    at: { readonly x: number; readonly y: number },
    frame: {
      readonly top: number;
      readonly bottom: number;
      readonly left: number;
      readonly right: number;
    },
  ): void;
  /** A press landed on surface `inside` (0: on none): menus it is outside of
   *  go. */
  dismissPopups(inside: number): void;
  /** What is dragged is let go on the desktop, instead of a release at
   *  `button`: "dropped" follows, its list empty when no files came. */
  dropHere(): void;
  /** Drags files of the desktop's own from where the pointer is, as a
   *  `text/uri-list`. */
  dragFiles(list: string): void;
  /** Writes text no key makes in the text field the keyboard is on; false when
   *  the program there has not said that it has one. */
  write(text: string): boolean;
  /** The same for what a key typed on another keyboard, where the key at that
   *  place (`evdev`) types something else here; false when it is to be pressed
   *  instead. */
  writeKey(evdev: number, text: string): boolean;
  /** The display X11 programs find (`$DISPLAY`); null where they cannot run. */
  readonly x11: string | null;
  /** Whether the processor draws in place of a GPU. */
  software(): boolean;
  /** The process every X11 program's windows are of; 0 when there is none. */
  x11Speaker(): number;
  output(size: WaylandSize, scale: number): void;
  layers(id: number, take?: boolean): WaylandLayer[];
  /** A layer's picture as a native image of window `host`'s Skia context. */
  image(host: number, layer: WaylandLayer): number;
  /** The user did something: programs waiting for them to be away wait on. */
  activeNow(): void;
  /** The screen is kept on (a video plays), or no more. */
  keepAwake(on: boolean): void;
  /** The window a program calls `handle` (`xdg_foreign`), or 0. */
  exported(handle: string): number;
  /** Picture `id` a program asked for ("capture"), as RGBA of the size it
   *  asked; null when there is none. */
  captured(id: number, pixels: Uint8Array | null): void;
  /** Puts `data`, by MIME type, on the clipboard; none clears it. */
  copy(data: ReadonlyMap<string, Uint8Array>): void;
  /** What the clipboard can be pasted as. */
  clipboardTypes(): string[];
  /** A descriptor the clipboard's data of type `mime` comes out of, which
   *  never waits; the caller closes it. Null when there is none. */
  paste(mime: string): number | null;
  /** What was said to programs goes out now, not at the end of the turn. */
  flush(): void;
  /** For a program the desktop starts (`$XDG_ACTIVATION_TOKEN`). */
  activationToken(): string;
  dispose(): void;
}

const COMMAND = {
  motion: 1,
  button: 2,
  leave: 3,
  axis: 4,
  key: 5,
  activate: 6,
  deactivate: 7,
  size: 8,
  close: 9,
  frame: 10,
  placePopup: 11,
  dismissPopups: 12,
  state: 13,
  output: 14,
  repeat: 15,
  flush: 16,
  drop: 17,
  activeNow: 18,
  keepAwake: 19,
  copy: 20,
  went: 21,
  hold: 22,
  letGo: 23,
  zone: 24,
  zoned: 25,
  framed: 26,
  shut: 27,
} as const;

const EVENT_VALUES = 16;
const LAYER_VALUES = 16;

const lines = (text: string) => text.split("\n").filter(Boolean);

/** The event `values` and `text` hold, or null for one this side does not
 *  know. */
export function decodeWaylandEvent(
  values: Float64Array,
  text: Uint8Array,
): WaylandServerEvent | null {
  const v = (index: number) => values[index] ?? 0;
  const string = () => new TextDecoder().decode(text);
  const id = v(1);
  switch (v(0)) {
    case 1:
      return { type: "created", id, client: v(2), pid: v(4) };
    case 2:
      return {
        type: "content",
        id,
        width: v(4),
        height: v(5),
        parent: v(6),
        dx: v(7),
        dy: v(8),
        geometry: { x: v(9), y: v(10), width: v(11), height: v(12) },
        buffer: { width: v(13), height: v(14) },
      };
    case 3:
      return { type: "title", id, title: string() };
    case 4:
      return { type: "app-id", id, appId: string() };
    case 5:
      return { type: "focus-requested", id, earned: v(4) !== 0 };
    case 6:
      return { type: "decoration", id, client: v(4) !== 0 };
    case 7:
      return { type: "move", id };
    case 8:
      return { type: "maximize", id, on: v(4) !== 0 };
    case 9:
      return { type: "minimize", id };
    case 10:
      return {
        type: "limits",
        id,
        minWidth: v(4),
        minHeight: v(5),
        maxWidth: v(6),
        maxHeight: v(7),
      };
    case 28:
      return { type: "reach", id, left: v(4), top: v(5), right: v(6), bottom: v(7) };
    case 11:
      return { type: "resize", id, edges: v(4) };
    case 12:
      return { type: "destroyed", id };
    case 13:
      return { type: "cursor", name: string() };
    case 14:
      return {
        type: "cursor-image",
        width: v(4),
        height: v(5),
        hotspotX: v(6),
        hotspotY: v(7),
        rgba: new Uint8ClampedArray(text),
      };
    case 15:
      return { type: "drawn", id };
    case 16:
      return { type: "fullscreen", id, on: v(4) !== 0 };
    case 17:
      return { type: "place-popup", id, parent: v(4), x: v(5), y: v(6), width: v(7), height: v(8) };
    case 18:
      return { type: "window-menu", id, x: v(4), y: v(5) };
    case 19:
      return { type: "parent", id, parent: v(4) };
    case 30:
      return { type: "zoned", id, x: v(4), y: v(5) };
    case 27:
      return { type: "modal", id, on: v(4) !== 0 };
    case 20:
      return { type: "drag-started", files: v(5) !== 0 };
    case 21:
      return { type: "drag-ended", taken: v(4) !== 0 };
    case 22:
      return { type: "dropped", list: string(), own: v(4) !== 0 };
    case 23:
      return {
        type: "layer",
        id,
        pid: v(14),
        level: LEVELS[v(4)] ?? "top",
        edges: {
          top: (v(5) & 1) !== 0,
          bottom: (v(5) & 2) !== 0,
          left: (v(5) & 4) !== 0,
          right: (v(5) & 8) !== 0,
        },
        zone: v(6),
        margin: { top: v(7), right: v(8), bottom: v(9), left: v(10) },
        keys: LAYER_KEYS[v(11)] ?? "none",
        size: { width: v(12), height: v(13) },
      };
    case 29:
      return {
        type: "pointer-held",
        id,
        hold: v(4)
          ? { locked: v(4) === 1, area: { x: v(5), y: v(6), width: v(7), height: v(8) } }
          : null,
      };
    case 24:
      return { type: "inhibit", id, on: v(4) !== 0 };
    case 25:
      return {
        type: "capture",
        id,
        area: { x: v(4), y: v(5), width: v(6), height: v(7) },
        pointer: v(8) !== 0,
        changed: v(9) !== 0,
      };
    case 26:
      return { type: "copied", types: v(4) === 0 ? lines(string()) : null };
    default:
      return null;
  }
}

/** Starts the server, drawing with the GL context of the native app `library`
 *  has running. */
export function startWaylandServer(
  library: string,
  size: WaylandSize,
  scale: number,
): WaylandServer {
  const { symbols: s } = (
    runtimeFFI as { dlopen(path: string, calls: typeof symbols): { symbols: Calls } }
  ).dlopen(library, symbols);
  const check = (value: number, failed = -1): number => {
    if (value === failed) throw new Error(`Wayland server: ${String(s.ys_error())}`);
    return value;
  };
  const command = (op: number, id = 0, a = 0, b = 0, c = 0, d = 0) => {
    check(s.ys_wl_command(op, id, a, b, c, d));
  };
  const name = new Uint8Array(256);
  const socket = new TextDecoder().decode(
    name.subarray(0, check(s.ys_wl_start(size.width, size.height, scale, name, name))),
  );
  const x11 = check(s.ys_wl_x11());
  const software = check(s.ys_wl_software()) !== 0;
  const values = new Float64Array(EVENT_VALUES);
  let text = new Uint8Array(4096);
  let rows = new Float64Array(LAYER_VALUES * 8);
  return {
    socket,
    x11: x11 < 0 ? null : `:${String(x11)}`,
    software: () => software,
    x11Speaker: () => check(s.ys_wl_x11_speaker()),
    dispatch: () => check(s.ys_wl_dispatch()),
    events() {
      const events: WaylandServerEvent[] = [];
      for (;;) {
        const taken = check(s.ys_wl_event(values, values, text, text));
        if (taken === 0) return events;
        const length = values[3] ?? 0;
        if (taken === 2) {
          text = new Uint8Array(length);
          continue;
        }
        const event = decodeWaylandEvent(values, text.slice(0, length));
        if (event) events.push(event);
      }
    },
    motion(id, x, y) {
      command(COMMAND.motion, id, x, y);
    },
    went(dx, dy) {
      command(COMMAND.went, 0, dx, dy);
    },
    allowHold(id) {
      command(COMMAND.hold, id);
    },
    button(button, released) {
      command(COMMAND.button, 0, button, released ? 1 : 0);
    },
    leave() {
      command(COMMAND.leave);
    },
    axis(dx, dy, stepsX = 0, stepsY = 0) {
      command(COMMAND.axis, 0, dx, dy, stepsX, stepsY);
    },
    key(evdev, down, forward, time) {
      command(COMMAND.key, 0, evdev, down ? 1 : 0, forward ? 1 : 0, time);
    },
    repeat(evdev, time) {
      command(COMMAND.repeat, 0, evdev, time);
    },
    letGo() {
      command(COMMAND.letGo);
    },
    flush() {
      command(COMMAND.flush);
    },
    activate(id) {
      if (id === null) command(COMMAND.deactivate);
      else command(COMMAND.activate, id);
    },
    shut(shut) {
      command(COMMAND.shut, 0, shut ? 1 : 0);
    },
    resize(id, target, resizing = false) {
      command(COMMAND.size, id, target?.width ?? 0, target?.height ?? 0, resizing ? 1 : 0);
    },
    state(id, { maximized, fullscreen, suspended }) {
      command(COMMAND.state, id, (maximized ? 1 : 0) | (fullscreen ? 2 : 0) | (suspended ? 4 : 0));
    },
    close(id) {
      command(COMMAND.close, id);
    },
    presented(id) {
      command(COMMAND.frame, id);
    },
    placePopup(id, room) {
      command(COMMAND.placePopup, id, room.x, room.y, room.width, room.height);
    },
    zone(room) {
      command(COMMAND.zone, 0, Math.round(room.width), Math.round(room.height));
    },
    zoned(id, at, { top, bottom, left, right }) {
      command(COMMAND.framed, id, top, bottom, left, right);
      command(COMMAND.zoned, id, at.x, at.y);
    },
    dismissPopups(inside) {
      command(COMMAND.dismissPopups, inside);
    },
    dropHere() {
      command(COMMAND.drop);
    },
    dragFiles(list) {
      const bytes = new TextEncoder().encode(list);
      check(s.ys_wl_drag(bytes, bytes));
    },
    output(target, density) {
      command(COMMAND.output, 0, target.width, target.height, density);
    },
    layers(id, take = false) {
      let count = check(s.ys_wl_layers(id, take ? 1 : 0, rows, rows));
      if (count * LAYER_VALUES > rows.length) {
        rows = new Float64Array(LAYER_VALUES * count);
        count = check(s.ys_wl_layers(id, take ? 1 : 0, rows, rows));
      }
      return Array.from({ length: count }, (_, index) => {
        const v = (field: number) => rows[index * LAYER_VALUES + field] ?? 0;
        return {
          picture: v(0),
          opaque: v(1) !== 0,
          size: { width: v(2), height: v(3) },
          from: { x: v(4), y: v(5), width: v(6), height: v(7) },
          to: { x: v(8), y: v(9), width: v(10), height: v(11) },
          news: { x: v(12), y: v(13), width: v(14), height: v(15) },
        };
      });
    },
    image: (host, layer) => check(s.ys_wl_image(host, layer.picture, layer.opaque ? 1 : 0), 0),
    activeNow() {
      command(COMMAND.activeNow);
    },
    keepAwake(on) {
      command(COMMAND.keepAwake, 0, on ? 1 : 0);
    },
    write(text) {
      const bytes = new TextEncoder().encode(text);
      return bytes.length > 0 && check(s.ys_wl_write(bytes, bytes)) === 1;
    },
    writeKey(evdev, text) {
      const bytes = new TextEncoder().encode(text);
      return bytes.length > 0 && check(s.ys_wl_write_key(evdev, bytes, bytes)) === 1;
    },
    exported(handle) {
      const bytes = new TextEncoder().encode(handle);
      return bytes.length ? check(s.ys_wl_exported(bytes, bytes)) : 0;
    },
    captured(id, pixels) {
      const bytes = pixels ?? new Uint8Array(0);
      check(s.ys_wl_captured(id, bytes, bytes));
    },
    copy(data) {
      for (const [mime, bytes] of data) {
        const name = new TextEncoder().encode(mime);
        check(s.ys_wl_copy_next(name, name, bytes, bytes));
      }
      command(COMMAND.copy);
    },
    clipboardTypes() {
      let out = new Uint8Array(1024);
      let length = check(s.ys_wl_clipboard(out, out));
      if (length > out.length) {
        out = new Uint8Array(length);
        length = check(s.ys_wl_clipboard(out, out));
      }
      return lines(new TextDecoder().decode(out.subarray(0, length)));
    },
    paste(mime) {
      const name = new TextEncoder().encode(mime);
      const from = s.ys_wl_paste(name, name);
      return from === -2 ? null : check(from);
    },
    activationToken() {
      const out = new Uint8Array(256);
      return new TextDecoder().decode(out.subarray(0, check(s.ys_wl_activation_token(out, out))));
    },
    dispose() {
      check(s.ys_wl_stop());
    },
  };
}
