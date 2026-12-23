// An engine in a process of its own (engine.h has the other side): what it is
// told goes to its standard input and what it says comes from its standard
// output, each message a kind and a length, two little-endian words, and its
// bytes. Its pictures are in memory both have, three of them, each the
// engine's again once it is said to be taken. Closing its input ends it, and
// so does this process going, however it goes.
import { spawn } from "node:child_process";
import { closeSync, ftruncateSync, openSync, unlinkSync } from "node:fs";
import { basename } from "node:path";
import { childEnvironment } from "../pty.ts";

declare const Bun: { mmap(path: string, options: { shared: boolean }): Uint8Array<ArrayBuffer> };

const PICTURES = 3;
/** The first kind of message that is an engine's own, either way. */
const OWN = 100;
/** No message is longer: a saved state, a film's own data. */
const LONGEST = 512 * 1024 * 1024;
/** How long an engine has to end, a little more than it gives itself. */
const PATIENCE_MS = 5000;

const SAY = {
  taken: 1,
  pause: 2,
  resume: 3,
  size: 4,
  key: 5,
  pointer: 6,
  wheel: 7,
  pads: 8,
} as const;
const HEAR = { ready: 1, picture: 2, sound: 3, failed: 4 } as const;

/** A picture the engine has drawn. Its pixels stay as they are until it is
 *  `taken`. */
export interface EnginePicture {
  readonly which: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, with nothing between the rows. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  /** How wide it is for its height, also where its pixels are not square. */
  readonly aspect: number;
}

/** A controller, in the order of the web's standard gamepad. */
export interface EnginePad {
  readonly index: number;
  /** The buttons held, as bits. */
  readonly buttons: number;
  /** Six, from -1 to 1. */
  readonly axes: readonly number[];
}

export interface EngineKey {
  readonly down: boolean;
  readonly again: boolean;
  /** The key's USB usage number, page 7. */
  readonly usage: number;
  /** What it types, 0 for nothing. */
  readonly character: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface EnginePointer {
  readonly what: "move" | "down" | "up";
  readonly button: number;
  /** In the picture, from 0 to 1. */
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}

export interface EngineLaunch {
  /** The engine's program. */
  readonly program: string;
  readonly words: readonly string[];
  /** What the user knows it as, for when it crashes. */
  readonly label: string;
  /** The most pixels one of its pictures has; 0: it draws none. */
  readonly pixels: number;
  /** It runs. */
  ready?(): void;
  picture?(picture: EnginePicture): void;
  /** Sound to play, the channels beside one another. */
  sound?(rate: number, channels: number, samples: Int16Array<ArrayBuffer>): void;
  /** One of the engine's own messages. */
  own?(kind: number, bytes: Uint8Array<ArrayBuffer>): void;
  /** It has ended. `trouble`: why, unless it was told to. */
  ended?(trouble: string | null): void;
}

export interface EngineProcess {
  /** Says one of the engine's own messages, `parts` one after another. */
  say(kind: number, ...parts: readonly Uint8Array[]): void;
  taken(picture: EnginePicture): void;
  pause(): void;
  resume(): void;
  /** The size it is shown at, in the screen's pixels. */
  size(width: number, height: number): void;
  key(key: EngineKey): void;
  pointer(pointer: EnginePointer): void;
  wheel(dx: number, dy: number): void;
  pads(pads: readonly EnginePad[]): void;
  /** Ends it; resolves once it has. What it says until then is still heard. */
  end(): Promise<void>;
}

/** Takes messages out of a stream of bytes. */
export function createMessageReader(
  hear: (kind: number, bytes: Uint8Array<ArrayBuffer>) => void,
): (bytes: Uint8Array) => void {
  const head = new Uint8Array(8);
  const view = new DataView(head.buffer);
  let have = 0;
  let body: Uint8Array<ArrayBuffer> | null = null;
  return (bytes) => {
    let at = 0;
    for (;;) {
      const into = body ?? head;
      const part = bytes.subarray(at, at + into.length - have);
      into.set(part, have);
      have += part.length;
      at += part.length;
      if (have < into.length) return;
      have = 0;
      if (body) {
        const whole = body;
        body = null;
        hear(view.getUint32(0, true), whole);
      } else {
        const size = view.getUint32(4, true);
        if (size > LONGEST) throw new RangeError("An engine said more than anybody can hear");
        body = new Uint8Array(size);
      }
    }
  };
}

/** Memory that a program started with its descriptor has too, and no other. */
function sharedMemory(bytes: number): {
  readonly descriptor: number;
  readonly memory: Uint8Array<ArrayBuffer>;
} {
  const path = `/dev/shm/yore-engine-${crypto.randomUUID()}`;
  const descriptor = openSync(path, "wx+", 0o600);
  try {
    ftruncateSync(descriptor, bytes);
    return { descriptor, memory: Bun.mmap(path, { shared: true }) };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  } finally {
    unlinkSync(path);
  }
}

/** Why an engine that nobody told to has ended. */
export function engineTrouble(
  label: string,
  end: { readonly said: string; readonly code: number | null; readonly signal: string | null },
  log: readonly string[],
): string {
  if (end.said) return end.said;
  const last = log.at(-1);
  const how = end.signal ? `crashed (${end.signal})` : `ended by itself (${String(end.code)})`;
  return `${label} ${how}${last ? `: ${last}` : ""}`;
}

export function startEngine(launch: EngineLaunch): EngineProcess {
  const room = Math.ceil((launch.pixels * 4) / 4096) * 4096;
  const shared = room ? sharedMemory(room * PICTURES) : null;
  let child;
  try {
    child = spawn(launch.program, launch.words, {
      env: childEnvironment(process.env),
      stdio: ["pipe", "pipe", "pipe", shared?.descriptor ?? "ignore"],
    });
  } finally {
    if (shared) closeSync(shared.descriptor);
  }
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new Error(`${launch.label} was started without pipes`);
  let open = true;
  let asked = false;
  let said = "";
  const log: string[] = [];

  const say = (kind: number, parts: readonly Uint8Array[]) => {
    if (!open || asked) return;
    const head = new Uint8Array(8);
    const view = new DataView(head.buffer);
    view.setUint32(0, kind, true);
    view.setUint32(
      4,
      parts.reduce((size, part) => size + part.byteLength, 0),
      true,
    );
    stdin.cork();
    stdin.write(head);
    for (const part of parts) if (part.byteLength) stdin.write(part);
    stdin.uncork();
  };
  /** Words, and after them numbers with a fraction. */
  const words = (kind: number, whole: readonly number[], real: readonly number[] = []) => {
    const bytes = new DataView(new ArrayBuffer((whole.length + real.length) * 4));
    whole.forEach((value, index) => {
      bytes.setUint32(index * 4, value, true);
    });
    real.forEach((value, index) => {
      bytes.setFloat32((whole.length + index) * 4, value, true);
    });
    say(kind, [new Uint8Array(bytes.buffer)]);
  };

  const hear = createMessageReader((kind, bytes) => {
    const view = new DataView(bytes.buffer);
    if (kind >= OWN) launch.own?.(kind - OWN, bytes);
    else if (kind === HEAR.ready) launch.ready?.();
    else if (kind === HEAR.failed) said = new TextDecoder().decode(bytes);
    else if (kind === HEAR.sound)
      launch.sound?.(
        view.getUint32(0, true),
        view.getUint32(4, true),
        new Int16Array(bytes.buffer, 8),
      );
    else if (kind === HEAR.picture && shared) {
      const which = view.getUint32(0, true);
      const width = view.getUint32(8, true);
      const height = view.getUint32(12, true);
      // Where it is, is not for it to say.
      if (which >= PICTURES || !width || !height || width * height * 4 > room)
        throw new RangeError("An engine showed a picture it has no room for");
      const picture = {
        which,
        width,
        height,
        data: new Uint8ClampedArray(shared.memory.buffer, which * room, width * height * 4),
        aspect: view.getFloat32(16, true) || width / height,
      };
      if (launch.picture) launch.picture(picture);
      else words(SAY.taken, [which]);
    }
  });

  stdout.on("data", (bytes: Uint8Array) => {
    try {
      hear(bytes);
    } catch (error) {
      if (!said) said = error instanceof Error ? error.message : String(error);
      child.kill("SIGKILL");
    }
  });
  let line = "";
  stderr.setEncoding("utf8");
  stderr.on("data", (text: string) => {
    const lines = (line + text).split("\n");
    line = (lines.pop() ?? "").slice(-1000);
    for (const each of lines) {
      if (!each.trim()) continue;
      console.warn(`[${basename(launch.program)}]`, each);
      log.push(each.trim());
      if (log.length > 20) log.shift();
    }
  });
  // It went; its end says so.
  stdin.on("error", () => {});

  const gone = new Promise<void>((resolve) => {
    const over = (code: number | null, signal: string | null) => {
      if (!open) return;
      open = false;
      try {
        launch.ended?.(asked ? null : engineTrouble(launch.label, { said, code, signal }, log));
      } finally {
        resolve();
      }
    };
    child.on("error", (error: Error) => {
      said = `${launch.label} could not be started: ${error.message}`;
      over(null, null);
    });
    // Once what it said is read too.
    child.on("close", over);
  });

  return {
    say(kind, ...parts) {
      say(OWN + kind, parts);
    },
    taken(picture) {
      words(SAY.taken, [picture.which]);
    },
    pause() {
      say(SAY.pause, []);
    },
    resume() {
      say(SAY.resume, []);
    },
    size(width, height) {
      words(SAY.size, [width, height]);
    },
    key(key) {
      const held =
        (key.shift ? 1 : 0) | (key.ctrl ? 2 : 0) | (key.alt ? 4 : 0) | (key.meta ? 8 : 0);
      words(SAY.key, [key.down ? 1 : 0, key.again ? 1 : 0, key.usage, key.character, held]);
    },
    pointer({ what, button, x, y, dx, dy }) {
      words(SAY.pointer, [["move", "down", "up"].indexOf(what), button], [x, y, dx, dy]);
    },
    wheel(dx, dy) {
      words(SAY.wheel, [], [dx, dy]);
    },
    pads(pads) {
      const each = 8 + 6 * 2;
      const bytes = new DataView(new ArrayBuffer(pads.length * each));
      pads.forEach((pad, at) => {
        bytes.setUint32(at * each, pad.index, true);
        bytes.setUint32(at * each + 4, pad.buttons, true);
        for (let axis = 0; axis < 6; axis++)
          bytes.setInt16(
            at * each + 8 + axis * 2,
            Math.round(Math.max(-1, Math.min(1, pad.axes[axis] ?? 0)) * 32767),
            true,
          );
      });
      say(SAY.pads, [new Uint8Array(bytes.buffer)]);
    },
    async end() {
      if (open && !asked) {
        asked = true;
        stdin.end();
        const kill = setTimeout(() => child.kill("SIGKILL"), PATIENCE_MS);
        await gone;
        clearTimeout(kill);
      }
      await gone;
    },
  };
}
