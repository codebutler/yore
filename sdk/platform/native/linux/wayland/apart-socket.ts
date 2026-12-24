// A Wayland socket for programs that are kept apart: who connects through it
// is refused what sandboxed programs are refused (pictures of the screen, the
// other windows, a clipboard manager's view), and is not told of what is
// copied (`wp_security_context_v1`; yore-native's src/linux/server/apart.rs).
import { closeSync, readSync, writeSync } from "node:fs";
import {
  awaitReadable,
  connectSocket,
  listenSocket,
  openPipe,
  sendFiles,
} from "../programs/libc.ts";

/** What Yore's own sandbox calls itself, and what for a program of the
 *  Macintosh, which is pasted into with Command: Alt here, or the logo key.
 *  apart.rs has the same. */
const ENGINE = "computer.yore.apart";
/** And one whose program has the clipboard while it has the keyboard, as other
 *  sandboxes' programs do. */
const TOLD = "computer.yore.sandbox";
const MAC_ENGINE = "computer.yore.apart.mac";
const MANAGER = "wp_security_context_manager_v1";
const PATIENCE_MS = 3000;

const [DISPLAY, REGISTRY, LISTED, CONTEXTS, CONTEXT, TAKEN] = [1, 2, 3, 4, 5, 6];

type Argument = number | string;

/** One request, or the bytes of an event in a test. */
export function waylandMessage(
  object: number,
  opcode: number,
  given: readonly Argument[],
): Uint8Array<ArrayBuffer> {
  const texts = given.map((it) => (typeof it === "string" ? new TextEncoder().encode(it) : null));
  const sizes = texts.map((text) => (text ? 4 + Math.ceil((text.length + 1) / 4) * 4 : 4));
  const size = 8 + sizes.reduce((sum, each) => sum + each, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, object, true);
  view.setUint32(4, ((size << 16) | opcode) >>> 0, true);
  let at = 8;
  for (const [index, it] of given.entries()) {
    const text = texts[index];
    if (text) {
      view.setUint32(at, text.length + 1, true);
      bytes.set(text, at + 4);
    } else view.setUint32(at, it as number, true);
    at += sizes[index] ?? 0;
  }
  return bytes;
}

interface WaylandEvent {
  readonly object: number;
  readonly opcode: number;
  readonly body: DataView;
}

/** The whole messages at the start of `bytes`, and what is left. */
export function waylandEvents(bytes: Uint8Array): { events: WaylandEvent[]; rest: Uint8Array } {
  const events: WaylandEvent[] = [];
  let rest = bytes;
  while (rest.length >= 8) {
    const view = new DataView(rest.buffer, rest.byteOffset, rest.byteLength);
    const head = view.getUint32(4, true);
    const size = head >>> 16;
    if (size < 8) throw new Error("the desktop's answer makes no sense");
    if (rest.length < size) break;
    events.push({
      object: view.getUint32(0, true),
      opcode: head & 0xffff,
      body: new DataView(rest.buffer, rest.byteOffset + 8, size - 8),
    });
    rest = rest.subarray(size);
  }
  return { events, rest };
}

function textAt(body: DataView, at: number): string {
  const length = body.getUint32(at, true);
  return new TextDecoder().decode(
    new Uint8Array(body.buffer, body.byteOffset + at + 4, Math.max(0, length - 1)),
  );
}

export interface ApartSocket {
  readonly path: string;
  /** The desktop answers at the socket for as long as somebody holds this open
   *  file: the sandbox does (`openSandbox`), and closes it here. */
  readonly hold: number;
}

/** Makes the socket `path`, on the desktop whose own socket is `desktop`, for
 *  the program `app`. Throws when that desktop cannot keep a program apart.
 *  `told`: the user lets it have the clipboard. `mac`: it is pasted into as a
 *  Macintosh is. */
export function openApartSocket(
  desktop: string,
  path: string,
  {
    app,
    instance,
    told = false,
    mac = false,
  }: {
    readonly app: string;
    readonly instance: string;
    readonly told?: boolean;
    readonly mac?: boolean;
  },
): ApartSocket {
  const connection = connectSocket(desktop);
  const toClose = [connection];
  try {
    /** Hears the events up to the answer to `callback`. */
    const hear = (callback: number, heard: (event: WaylandEvent) => void) => {
      let rest = new Uint8Array(0);
      const until = performance.now() + PATIENCE_MS;
      for (;;) {
        const left = until - performance.now();
        if (left <= 0 || !awaitReadable(connection, left)) throw new Error("no answer");
        const piece = new Uint8Array(4096);
        const count = readSync(connection, piece);
        if (!count) throw new Error("the connection ended");
        const all = new Uint8Array(rest.length + count);
        all.set(rest);
        all.set(piece.subarray(0, count), rest.length);
        const { events, rest: after } = waylandEvents(all);
        rest = after.slice();
        for (const event of events) {
          if (event.object === DISPLAY && event.opcode === 0)
            throw new Error(textAt(event.body, 8) || "refused");
          if (event.object === callback) return;
          heard(event);
        }
      }
    };
    const say = (object: number, opcode: number, given: Argument[], files: number[] = []) => {
      const message = waylandMessage(object, opcode, given);
      if (files.length) sendFiles(connection, message, files);
      else writeSync(connection, message);
    };
    say(DISPLAY, 1, [REGISTRY]);
    say(DISPLAY, 0, [LISTED]);
    const managers: number[] = [];
    hear(LISTED, ({ object, opcode, body }) => {
      if (object === REGISTRY && opcode === 0 && textAt(body, 4) === MANAGER)
        managers.push(body.getUint32(0, true));
    });
    const [manager] = managers;
    if (manager === undefined) throw new Error(`it has no ${MANAGER}`);
    const listener = listenSocket(path);
    toClose.push(listener);
    const { read, write } = openPipe();
    toClose.push(read);
    try {
      say(REGISTRY, 0, [manager, MANAGER, 1, CONTEXTS]);
      say(CONTEXTS, 1, [CONTEXT], [listener, read]);
      say(CONTEXT, 1, [told ? TOLD : mac ? MAC_ENGINE : ENGINE]);
      say(CONTEXT, 2, [app]);
      say(CONTEXT, 3, [instance]);
      say(CONTEXT, 4, []);
      say(DISPLAY, 0, [TAKEN]);
      hear(TAKEN, () => {});
    } catch (error) {
      closeSync(write);
      throw error;
    }
    return { path, hold: write };
  } catch (error) {
    throw new Error(
      `This desktop cannot keep a program apart: ${error instanceof Error ? error.message : ""}`,
      { cause: error },
    );
  } finally {
    for (const file of toClose) closeSync(file);
  }
}
