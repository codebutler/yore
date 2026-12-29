// A WASM-4 cartridge on Linux: on Wasmtime, in a process of its own
// (sdk/platform/native/linux/engine/wasm4.c), whose messages are these.
import type { StartEngine } from "../../../platform/native/linux/engine/contract.ts";
import {
  WASM4_HEIGHT,
  WASM4_WIDTH,
  type Wasm4SavedState,
} from "../../../platform/vendors/wasm4-runtime.ts";
import { exportWasm4Globals } from "../../../platform/vendors/wasm4-state.ts";
import { createEngineSound } from "../../internal/engine-view.ts";
import type { Wasm4Boot, Wasm4Engine, Wasm4Heard, Wasm4Machine } from "./engine.ts";

const SAY = {
  disk: 0,
  cartridge: 1,
  input: 2,
  restart: 3,
  keepState: 4,
  state: 5,
  newDisk: 6,
  netplay: 7,
} as const;
const HEAR = { disk: 0, state: 1, trace: 2, trouble: 3, restarted: 4 } as const;

const PAGE = 65536;
const DISK = 1024;

/** Where things are on this computer. */
export interface Wasm4Places {
  readonly start: StartEngine;
  /** The engines' programs. */
  readonly engines: string;
}

/** A state as the program has it: its memory, its disk, and each of its
 *  variables with what kind it is. A state's own are text, as a browser gives
 *  them, so that it is one state wherever it was made. */
export function readNativeState(bytes: Uint8Array): Wasm4SavedState {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint16(PAGE, true);
  const globals: Record<string, string> = {};
  let at = PAGE + 2 + size;
  while (at < bytes.length) {
    const kind = view.getUint8(at);
    const value = at + 1;
    const length = view.getUint32(at + 9, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 13, at + 13 + length));
    globals[name] = String(
      kind === 0
        ? view.getInt32(value, true)
        : kind === 1
          ? view.getBigInt64(value, true)
          : kind === 2
            ? view.getFloat32(value, true)
            : view.getFloat64(value, true),
    );
    at += 13 + length;
  }
  return { memory: bytes.slice(0, PAGE), globals, disk: bytes.slice(PAGE + 2, PAGE + 2 + size) };
}

/** `kinds`: what kind each variable of the cartridge is, from a state of it. */
export function writeNativeState(
  state: Wasm4SavedState,
  kinds: ReadonlyMap<string, number>,
): Uint8Array {
  if (state.memory.length !== PAGE || state.disk.length > DISK)
    throw new Error("Invalid WASM-4 save state");
  const parts = Object.entries(state.globals).flatMap(([name, text]) => {
    const kind = kinds.get(name);
    if (kind === undefined) return [];
    const letters = new TextEncoder().encode(name);
    const part = new Uint8Array(13 + letters.length);
    const view = new DataView(part.buffer);
    view.setUint8(0, kind);
    if (kind === 0) view.setInt32(1, Number(text), true);
    else if (kind === 1) view.setBigInt64(1, BigInt(text), true);
    else if (kind === 2) view.setFloat32(1, Number(text), true);
    else view.setFloat64(1, Number(text), true);
    view.setUint32(9, letters.length, true);
    part.set(letters, 13);
    return [part];
  });
  const head = PAGE + 2 + state.disk.length;
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, head));
  bytes.set(state.memory);
  new DataView(bytes.buffer).setUint16(PAGE, state.disk.length, true);
  bytes.set(state.disk, PAGE + 2);
  let at = head;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** What kind each variable in a program's state is. */
export function nativeStateKinds(bytes: Uint8Array): Map<string, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kinds = new Map<string, number>();
  let at = PAGE + 2 + view.getUint16(PAGE, true);
  while (at < bytes.length) {
    const length = view.getUint32(at + 9, true);
    kinds.set(
      new TextDecoder().decode(bytes.subarray(at + 13, at + 13 + length)),
      view.getUint8(at),
    );
    at += 13 + length;
  }
  return kinds;
}

interface Waiting<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

function start(
  places: Wasm4Places,
  boot: Wasm4Boot,
  hear: (heard: Wasm4Heard) => void,
): Wasm4Machine {
  if (boot.bytes.length > PAGE) throw new Error("WASM-4 cartridge exceeds 64 KiB");
  const cartridge = exportWasm4Globals(boot.bytes);
  const sound = createEngineSound();
  let disk = (boot.disk ?? new Uint8Array()).slice(0, DISK);
  let kept: Uint8Array | null = null;
  let over = "";
  let disposal: Promise<void> | null = null;
  const states: Waiting<Uint8Array>[] = [];
  const restarts: Waiting<void>[] = [];
  const refuse = (why: string) => {
    for (const { reject } of [...states.splice(0), ...restarts.splice(0)]) reject(new Error(why));
  };

  const engine = places.start({
    program: `${places.engines}/wasm4`,
    words: [],
    label: "WASM-4",
    pixels: WASM4_WIDTH * WASM4_HEIGHT,
    ready() {
      if (!disposal) hear({ type: "ready" });
    },
    picture(picture) {
      if (!disposal) hear({ type: "frame", pixels: picture.data });
      engine.taken(picture);
    },
    sound: sound.play,
    own(kind, bytes) {
      if (kind === HEAR.disk) {
        disk = bytes;
        hear({ type: "disk", bytes });
      } else if (disposal) return;
      else if (kind === HEAR.state) {
        const waiting = states.shift();
        if (bytes.length) waiting?.resolve(bytes);
        else waiting?.reject(new Error("No cartridge is running"));
      } else if (kind === HEAR.trace) {
        const text = new TextDecoder(bytes[0] ? "utf-16le" : "utf-8").decode(bytes.subarray(1));
        hear({ type: "trace", message: text });
      } else if (kind === HEAR.trouble) {
        const message = new TextDecoder().decode(bytes);
        restarts.shift()?.reject(new Error(message));
        hear({ type: "error", message });
      } else if (kind === HEAR.restarted) restarts.shift()?.resolve();
    },
    ended(trouble) {
      over = trouble ?? "WASM-4 cartridge stopped";
      refuse(over);
      if (trouble !== null && !disposal) hear({ type: "error", message: trouble });
    },
  });
  if (disk.length) engine.say(SAY.disk, disk);
  engine.say(SAY.cartridge, cartridge);

  const running = () => {
    if (over || disposal) throw new Error(over || "WASM-4 cartridge stopped");
  };
  const state = async () => {
    running();
    return new Promise<Uint8Array>((resolve, reject) => {
      states.push({ resolve, reject });
      engine.say(SAY.keepState);
    });
  };
  const restart = async (kind: number, ...bytes: Uint8Array[]) => {
    running();
    return new Promise<void>((resolve, reject) => {
      restarts.push({ resolve, reject });
      engine.say(kind, ...bytes);
    });
  };
  /** Says how it went; what failed was said already. */
  const notice = (done: Promise<unknown>, message: string) => {
    done.then(
      () => {
        hear({ type: "notice", message });
      },
      () => {},
    );
  };

  return {
    input(gamepads, x, y, buttons) {
      const bytes = new DataView(new ArrayBuffer(9));
      for (let at = 0; at < 4; at++) bytes.setUint8(at, gamepads[at] ?? 0);
      bytes.setInt16(4, x, true);
      bytes.setInt16(6, y, true);
      bytes.setUint8(8, buttons);
      engine.say(SAY.input, new Uint8Array(bytes.buffer));
    },
    netplay(active, playerIndex) {
      const slot = Math.max(0, Math.min(3, Math.trunc(playerIndex)));
      engine.say(SAY.netplay, Uint8Array.of(active ? 4 | slot : 0));
    },
    restart() {
      notice(restart(SAY.restart), "Cartridge restarted");
    },
    saveState() {
      const saving = state().then((bytes) => {
        kept = bytes;
      });
      notice(saving, "State saved");
    },
    loadState() {
      if (!kept) hear({ type: "notice", message: "Save a state first" });
      else {
        engine.say(SAY.state, kept);
        hear({ type: "notice", message: "State loaded" });
      }
    },
    exportState: async () => readNativeState(await state()),
    async importState(saved) {
      engine.say(SAY.state, writeNativeState(saved, nativeStateKinds(await state())));
    },
    exportDisk: () => Promise.resolve(disk.slice()),
    async importDisk(bytes) {
      if (bytes.length > DISK) throw new Error("WASM-4 disk exceeds 1024 bytes");
      const importing = restart(SAY.newDisk, bytes);
      notice(importing, "Disk imported; cartridge restarted");
      await importing;
    },
    dispose: () =>
      (disposal ??= (async () => {
        refuse("WASM-4 cartridge stopped");
        sound.close();
        await engine.end();
      })()),
  };
}

export const linuxWasm4 = (places: Wasm4Places): Wasm4Engine => ({
  start: (boot, hear) => start(places, boot, hear),
});
