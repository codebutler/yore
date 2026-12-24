// The display itself, for a desktop that is no other session's window
// (yore-native's src/linux/display/): the seat, its screens and its devices,
// behind the C calls `ys_display_*` of the native library. Once it is open,
// the desktop's one native window covers every screen, and its input and
// frames are the display's.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  ys_display_open: { args: [], returns: "i32" },
  ys_display_close: { args: [], returns: "i32" },
  ys_display_screens: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_display_configure: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_display_devices: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_display_let_in: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_display_sleep: { args: ["i32"], returns: "i32" },
  ys_display_stay: { args: [], returns: "i32" },
  ys_display_pointer: { args: [], returns: "i32" },
  ys_display_hears: { args: [], returns: "i32" },
  ys_display_place_pointer: { args: ["f64", "f64"], returns: "i32" },
  ys_display_confine: { args: ["f64", "f64", "f64", "f64"], returns: "i32" },
  ys_error: { args: [], returns: "cstring" },
} as const;

interface Calls {
  ys_display_open(): number;
  ys_display_close(): number;
  ys_display_screens(out: Uint8Array, bytes: Uint8Array): number;
  ys_display_configure(json: Uint8Array, bytes: Uint8Array): number;
  ys_display_devices(json: Uint8Array, bytes: Uint8Array): number;
  ys_display_let_in(json: Uint8Array, bytes: Uint8Array): number;
  ys_display_sleep(asleep: number): number;
  ys_display_stay(): number;
  ys_display_pointer(): number;
  ys_display_hears(): number;
  ys_display_place_pointer(x: number, y: number): number;
  ys_display_confine(x: number, y: number, width: number, height: number): number;
  ys_error(): unknown;
}

export interface ScreenMode {
  readonly width: number;
  readonly height: number;
  /** In millihertz. */
  readonly refresh: number;
  readonly preferred: boolean;
}

/** A connected screen. */
export interface LinuxScreen {
  /** Its connector (`eDP-1`), the name it has in the settings. */
  readonly name: string;
  readonly make: string;
  readonly model: string;
  /** Width and height in millimetres, where it says. */
  readonly size: readonly [number, number] | null;
  readonly enabled: boolean;
  readonly modes: readonly ScreenMode[];
  /** Width, height and rate now (null: off). */
  readonly mode: readonly [number, number, number] | null;
  /** Its place in the desktop, in logical pixels, as it is turned. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** How far its picture is turned on it, clockwise, in degrees. */
  readonly rotation: number;
  /** Whether the picture can be turned: false once it was tried in vain. */
  readonly turns: boolean;
  readonly vrr: boolean;
}

/** What the user chose for a screen; what is left out the desktop chooses. */
export interface ScreenChoice {
  readonly enabled?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly refresh?: number;
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
  readonly rotation?: number;
  /** The first of the screens. */
  readonly main?: boolean;
  readonly vrr?: boolean;
}

export type ScreenChoices = Readonly<Record<string, ScreenChoice>>;

/** How the mice and touchpads behave. */
export interface PointerSetup {
  readonly mouse: PointingSetup;
  readonly touchpad: PointingSetup;
  /** The main button is the right one. */
  readonly leftHanded: boolean;
  /** A touchpad clicks when it is tapped. */
  readonly tap: boolean;
  /** A touchpad is still while a key is typed. */
  readonly pauseWhileTyping: boolean;
}

export interface PointingSetup {
  /** From -1, the slowest, to 1. */
  readonly speed: number;
  /** The page follows the fingers, not the wheel. */
  readonly natural: boolean;
}

export interface LinuxDisplay {
  screens(): LinuxScreen[];
  /** Lays the screens out; the window's geometry changes with them. */
  configure(choices: ScreenChoices): void;
  /** For the mice and touchpads there are, and each that comes. */
  setPointers(setup: PointerSetup): void;
  /** Hears, of what comes over Bluetooth, only the devices with these
   *  addresses; null: all of it. The window hears of the others that they come
   *  and go, and the digits they type (event 41). */
  letIn(addresses: readonly string[] | null): void;
  /** Turns the screens off to save power, or on again. */
  sleep(asleep: boolean): void;
  /** What the screens show stays there when the display is given back, until
   *  the next program shows something, or for 15 seconds. No frame is shown
   *  after this. */
  stay(): void;
  /** Shows the pointer where it is now, on screens that have no plane for it:
   *  it is part of their picture there. A frame that is presented has it. */
  showPointer(): void;
  /** Whether the keyboards and pointers are heard: false when they could not be
   *  opened again after another session had them, which this tries once more. */
  hears(): boolean;
  /** Puts the pointer there: somebody at another computer moved it. */
  placePointer(x: number, y: number): void;
  /** Keeps the pointer in a part of the desktop; null: it goes anywhere. */
  confinePointer(
    area: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    } | null,
  ): void;
}

/** Takes the display, before the app and its window are made: they give it
 *  back when the app closes. Throws, saying why, where there is none. */
export function openLinuxDisplay(library: string): LinuxDisplay {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen(library, symbols).symbols;
  const checked = (value: number): number => {
    if (value < 0) throw new Error(`Display: ${String(calls.ys_error())}`);
    return value;
  };
  checked(calls.ys_display_open());
  return {
    screens() {
      let out = new Uint8Array(16 * 1024);
      let length = checked(calls.ys_display_screens(out, out));
      if (length > out.length) {
        out = new Uint8Array(length);
        length = checked(calls.ys_display_screens(out, out));
      }
      return JSON.parse(new TextDecoder().decode(out.subarray(0, length))) as LinuxScreen[];
    },
    configure(choices) {
      const json = new TextEncoder().encode(JSON.stringify(choices));
      checked(calls.ys_display_configure(json, json));
    },
    setPointers(setup) {
      const json = new TextEncoder().encode(JSON.stringify(setup));
      checked(calls.ys_display_devices(json, json));
    },
    letIn(addresses) {
      const json = new TextEncoder().encode(JSON.stringify({ addresses }));
      checked(calls.ys_display_let_in(json, json));
    },
    sleep(asleep) {
      checked(calls.ys_display_sleep(asleep ? 1 : 0));
    },
    stay() {
      checked(calls.ys_display_stay());
    },
    showPointer() {
      checked(calls.ys_display_pointer());
    },
    hears: () => checked(calls.ys_display_hears()) === 1,
    placePointer(x, y) {
      checked(calls.ys_display_place_pointer(x, y));
    },
    confinePointer(area) {
      checked(
        calls.ys_display_confine(
          area?.left ?? 0,
          area?.top ?? 0,
          area?.width ?? 0,
          area?.height ?? 0,
        ),
      );
    },
  };
}
