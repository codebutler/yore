// The desktop's end of libei (eis/eis.c, libyore-eis.so): what a program that may
// use the desktop does with a pointer, a keyboard and a touch screen of its own.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import { closeSync } from "node:fs";
import { connect, type NetConnectOpts, type Socket } from "node:net";

const symbols = { yore_eis_open: { args: ["buffer"], returns: "i32" } } as const;
interface Calls {
  yore_eis_open(ends: Int32Array): number;
}

/** What the program has: said when it begins, and again when it changes. */
export interface EisDevices {
  /** What the user allowed: the portal's bits. */
  readonly allowed: number;
  /** Whether what it does counts now. If not, it has no device. */
  readonly on: boolean;
  /** The monitors, in the one area that holds them all: whole numbers from 0. */
  readonly screens: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
  /** xkb's text of the layouts, and which of them is in use. */
  readonly keymap: string;
  readonly layout: number;
}

/** What the program did. `number` is the kernel's of a button or a key, or the
 *  program's own of a finger; places are in the area of the monitors, and clicks
 *  of a wheel may be parts of one. Any number may be none (`NaN`). */
export type EisEvent =
  | {
      readonly type: "move" | "moveTo" | "scroll" | "wheel";
      readonly x: number;
      readonly y: number;
    }
  | { readonly type: "button" | "key"; readonly number: number; readonly down: boolean }
  | {
      readonly type: "finger";
      readonly number: number;
      /** Null as it goes up. */
      readonly at: { readonly x: number; readonly y: number } | null;
    }
  /** Devices of its are gone, with whatever was held on them. */
  | { readonly type: "letGo" };

export interface EisConnection {
  /** The program's end, an open file, whoever gives it to the program to close. */
  readonly file: number;
  say(devices: EisDevices): void;
  /** Ends it, and `ended` is not called any more. */
  close(): void;
}

export type OpenEis = (
  devices: EisDevices,
  heard: (event: EisEvent) => void,
  /** The program ended it. */
  ended: () => void,
) => EisConnection;

const [MOVE, MOVE_TO, BUTTON, SCROLL, WHEEL, KEY, FINGER, FINGER_UP, LET_GO] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9,
];
/** `struct said`. */
const EVENT_BYTES = 24;

/** `struct setup`, and what comes behind it. */
export function eisSetup({ allowed, on, screens, keymap, layout }: EisDevices): Uint8Array {
  const text = new TextEncoder().encode(keymap);
  const head = Uint32Array.from([
    allowed,
    on ? 1 : 0,
    layout,
    screens.length,
    text.length,
    ...screens.flatMap(({ x, y, width, height }) => [x, y, width, height]),
  ]);
  return new Uint8Array(Buffer.concat([new Uint8Array(head.buffer), text]));
}

function eventOf(kind: number, number: number, x: number, y: number): EisEvent | null {
  switch (kind) {
    case MOVE:
      return { type: "move", x, y };
    case MOVE_TO:
      return { type: "moveTo", x, y };
    case SCROLL:
      return { type: "scroll", x, y };
    case WHEEL:
      return { type: "wheel", x, y };
    case BUTTON:
      return { type: "button", number, down: x === 1 };
    case KEY:
      return { type: "key", number, down: x === 1 };
    case FINGER:
      return { type: "finger", number, at: { x, y } };
    case FINGER_UP:
      return { type: "finger", number, at: null };
    case LET_GO:
      return { type: "letGo" };
    default:
      return null;
  }
}

/** Cuts what comes into events. */
export function eisEvents(heard: (event: EisEvent) => void): (bytes: Uint8Array) => void {
  let left: Uint8Array = new Uint8Array(0);
  return (bytes) => {
    const all = left.length ? new Uint8Array(Buffer.concat([left, bytes])) : bytes;
    const view = new DataView(all.buffer, all.byteOffset, all.byteLength);
    let at = 0;
    for (; at + EVENT_BYTES <= all.length; at += EVENT_BYTES) {
      const event = eventOf(
        view.getUint32(at, true),
        view.getUint32(at + 4, true),
        view.getFloat64(at + 8, true),
        view.getFloat64(at + 16, true),
      );
      if (event) heard(event);
    }
    left = all.slice(at);
  };
}

/** Opens such connections with the library at `library`, which is loaded with
 *  the first. Throws where libei is not there. */
export function eisConnections(library: string): OpenEis {
  let calls: Calls | null = null;
  return (devices, heard, ended) => {
    calls ??= (
      runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: Calls } }
    ).dlopen(library, symbols).symbols;
    const ends = new Int32Array(2);
    const failed = calls.yore_eis_open(ends);
    if (failed) throw new Error(`libei makes no connection (${String(failed)})`);
    const [file = -1, desktop = -1] = ends;
    let socket: Socket;
    try {
      // (Node's own types leave out that `connect` takes an open one.)
      socket = connect({ fd: desktop } as unknown as NetConnectOpts);
    } catch (error) {
      closeSync(desktop);
      closeSync(file);
      throw error;
    }
    let open = true;
    const over = () => {
      if (!open) return;
      open = false;
      socket.destroy();
      ended();
    };
    socket.on("data", eisEvents(heard));
    socket.on("error", over);
    socket.on("close", over);
    socket.write(eisSetup(devices));
    return {
      file,
      say(changed) {
        if (open) socket.write(eisSetup(changed));
      },
      close() {
        open = false;
        socket.destroy();
      },
    };
  };
}
