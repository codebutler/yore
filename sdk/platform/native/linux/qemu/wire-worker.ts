// Hears all that one QEMU says, in a thread that waits for it: its consoles,
// the guest's helper and QEMU's D-Bus, whose calls it answers itself. QEMU
// stands still while it waits for some of those answers, and the pictures come
// as memory it shares, which a socket of the runtime would lose.
//
// It ends when all of the sockets are closed. What the program says to QEMU it
// writes itself: this thread hears nothing while it waits.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE, messageStream, NO_REPLY, Variant, encodeMessage } from "../dbus/wire.ts";
import type { DBusMessage, DBusValue } from "../dbus/wire.ts";
import type { MachineRect } from "../../../machine-host.ts";
import {
  memoryBytes,
  receive,
  send,
  shareMemory,
  unshareMemory,
  waitFor,
  type SharedMemory,
} from "../open-files.ts";
import type { Channel } from "./command.ts";
import { clip, layoutOf, readPixels, union, type Frame } from "./pixels.ts";

/** What a socket is for: a channel of bytes, QEMU's own D-Bus, or one on which
 *  QEMU calls us (the picture, the sound). */
export type SocketRole = Channel | "bus" | "picture" | "sound";

export interface WireStart {
  readonly sockets: readonly { readonly role: SocketRole; readonly socket: number }[];
  /** The folder QEMU keeps its D-Bus keys in. */
  readonly keys: string;
}

export type WireNews =
  | { readonly type: "bytes"; readonly channel: Channel; readonly bytes: Uint8Array }
  /** Its D-Bus let us in: calls may follow. */
  | { readonly type: "admitted" }
  | { readonly type: "message"; readonly bytes: Uint8Array }
  | { readonly type: "size"; readonly width: number; readonly height: number }
  | {
      readonly type: "painted";
      readonly part: MachineRect;
      readonly pixels: Uint8ClampedArray<ArrayBuffer>;
    }
  | { readonly type: "rate"; readonly rate: number; readonly channels: number }
  | { readonly type: "samples"; readonly samples: Int16Array }
  | { readonly type: "closed"; readonly role: SocketRole }
  | { readonly type: "ended" };

const LISTENER = "org.qemu.Display1.Listener";
const SOUND = "org.qemu.Display1.AudioOutListener";
const MAP = `${LISTENER}.Unix.Map`;
/** What GLib, which speaks for QEMU, calls its keys. */
const KEY_FILE = "org_gtk_gdbus_general";
/** More than a screen has: a size past it is a mistake, or meant to be one. */
const MOST = 16_384;

const scope = self as unknown as {
  postMessage(news: WireNews, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WireStart>) => void) | null;
};

declare const Bun: { sleepSync(ms: number): void };

/** Everything is written, also when the socket is full for a moment. */
function write(socket: number, bytes: Uint8Array): void {
  for (let at = 0, tries = 0; at < bytes.length && tries < 1000; ) {
    const sent = send(socket, bytes.subarray(at));
    at += sent;
    if (!sent) {
      tries++;
      Bun.sleepSync(1);
    }
  }
}

const hex = (text: string) => Buffer.from(text).toString("hex");
const fromHex = (text: string) => Buffer.from(text, "hex").toString();

/** Shows that we can read what QEMU wrote into the machine's folder, the only
 *  way in: from inside its sandbox it cannot see which program is at the other
 *  end, so our user number alone (`EXTERNAL`) says nothing to it. */
function proof(challenge: string, keys: string): string {
  const [file, id, theirs] = fromHex(challenge).split(" ");
  if (file !== KEY_FILE) throw new Error("QEMU's D-Bus asks for a key of another kind");
  const line = readFileSync(join(keys, KEY_FILE), "utf8")
    .split("\n")
    .find((each) => each.startsWith(`${String(id)} `));
  const ours = randomBytes(16).toString("hex");
  const hash = createHash("sha1");
  hash.update(`${String(theirs)}:${ours}:${line?.split(" ")[2] ?? ""}`);
  return hex(`${ours} ${hash.digest("hex")}`);
}

/** Says who we are on a D-Bus of two, and gives `heard` what comes after. */
function admission(
  socket: number,
  keys: string,
  admitted: () => void,
  heard: (bytes: Uint8Array) => void,
): (bytes: Uint8Array) => void {
  const say = (line: string) => {
    write(socket, new TextEncoder().encode(`${line}\r\n`));
  };
  say(`\0AUTH DBUS_COOKIE_SHA1 ${hex(String(process.getuid?.() ?? 0))}`);
  let line = "";
  let done = false;
  return (bytes) => {
    if (done) {
      heard(bytes);
      return;
    }
    line += new TextDecoder("latin1").decode(bytes);
    while (line.includes("\r\n")) {
      const [said = ""] = line.split("\r\n", 1);
      line = line.slice(said.length + 2);
      if (said.startsWith("DATA ")) say(`DATA ${proof(said.slice(5), keys)}`);
      else if (said.startsWith("OK")) say("NEGOTIATE_UNIX_FD");
      else if (said === "AGREE_UNIX_FD") {
        // It speaks only when it is asked, or after this.
        say("BEGIN");
        done = true;
        admitted();
        return;
      } else throw new Error(`QEMU's D-Bus refused the connection: ${said}`);
    }
  };
}

const numbers = (values: readonly DBusValue[]) => values.map(Number);

/** The picture as it is now, the memory it is in when that is QEMU's, and what
 *  of it was not told yet. */
let frame: Frame | null = null;
let shared: SharedMemory | null = null;
let changed: MachineRect | null = null;

function show(next: Frame, memory: SharedMemory | null): void {
  const { width, height, stride, format, bytes } = next;
  const layout = layoutOf(format);
  if (
    !layout ||
    [width, height].some((each) => each < 1 || each > MOST) ||
    stride < width * layout.bytes ||
    bytes.length < stride * height
  ) {
    if (memory) unshareMemory(memory);
    throw new Error("QEMU showed a picture that makes no sense");
  }
  if (frame?.width !== width || frame.height !== height)
    scope.postMessage({ type: "size", width, height });
  frame = next;
  if (shared) unshareMemory(shared);
  shared = memory;
  changed = { x: 0, y: 0, width, height };
}

/** A picture in memory QEMU goes on drawing into. */
function showShared(values: readonly number[], file: number | undefined): void {
  if (file === undefined) throw new Error("QEMU showed a picture without its memory");
  try {
    const [, offset = 0, width = 0, height = 0, stride = 0, format = 0] = values;
    const length = offset + stride * height;
    // Past the file's end there is no memory, and reading there ends us.
    if (!(length > 0) || fstatSync(file).size < length)
      throw new Error("QEMU showed a picture that is not all there");
    const memory = shareMemory(file, length);
    show({ bytes: memoryBytes(memory).subarray(offset), width, height, stride, format }, memory);
  } finally {
    closeSync(file);
  }
}

/** A part that comes by itself, because the picture's memory cannot be shared. */
function patch(values: readonly number[], bytes: Uint8Array): void {
  const [x = 0, y = 0, width = 0, height = 0, stride = 0, format = 0] = values;
  if (!frame || shared || format !== frame.format) return;
  const size = layoutOf(format)?.bytes ?? 0;
  const part = clip({ x, y, width, height }, frame);
  if (!size || part?.width !== width || part.height !== height) return;
  if (stride < width * size || bytes.length < stride * height) return;
  for (let line = 0; line < height; line++)
    frame.bytes.set(
      bytes.subarray(line * stride, line * stride + width * size),
      (y + line) * frame.stride + x * size,
    );
  changed = union(changed, part);
}

/** Tells what changed since the last time, all in one. */
function paint(): void {
  const part = frame && changed && clip(changed, frame);
  changed = null;
  if (!frame || !part) return;
  const pixels = readPixels(frame, part);
  scope.postMessage({ type: "painted", part, pixels }, [pixels.buffer]);
}

/** What QEMU calls. The rest (its own pointer) is answered and means nothing. */
function called({ interface: iface, member, body = [] }: DBusMessage, files: number[]): void {
  const last = body.at(-1);
  const bytes = last instanceof Uint8Array ? last : null;
  if (iface === MAP && member === "ScanoutMap") showShared(numbers(body), files.shift());
  else if (iface === MAP && member === "UpdateMap") {
    const [x = 0, y = 0, width = 0, height = 0] = numbers(body);
    changed = union(changed, { x, y, width, height });
  } else if (iface === LISTENER && member === "Scanout" && bytes) {
    const [width = 0, height = 0, stride = 0, format = 0] = numbers(body.slice(0, 4));
    // Its own copy: parts are written into it.
    show({ bytes: bytes.slice(), width, height, stride, format }, null);
  } else if (iface === LISTENER && member === "Update" && bytes)
    patch(numbers(body.slice(0, 6)), bytes);
  else if (iface === SOUND && member === "Init") {
    const [, bits, , , rate = 0, channels = 0] = numbers(body);
    if (bits === 16) scope.postMessage({ type: "rate", rate, channels });
  } else if (iface === SOUND && member === "Write") {
    if (!bytes || bytes.length < 2) return;
    const samples = new Int16Array(bytes.slice(0, bytes.length & ~1).buffer);
    scope.postMessage({ type: "samples", samples }, [samples.buffer]);
  }
}

/** Answers QEMU's calls on `socket`. */
function listener(socket: number, keys: string, interfaces: readonly string[]) {
  const files: number[] = [];
  let serial = 0;
  const properties = new Map<DBusValue, DBusValue>([["Interfaces", new Variant("as", interfaces)]]);
  const hear = messageStream((message) => {
    if (message.type !== MESSAGE.call) return;
    let problem = "";
    try {
      called(message, files);
    } catch (error) {
      problem = String(error);
      console.error("[machine]", problem);
    }
    if ((message.flags ?? 0) & NO_REPLY) return;
    const answer = {
      serial: ++serial,
      flags: NO_REPLY,
      replySerial: message.serial,
      ...(message.sender ? { destination: message.sender } : {}),
    };
    const { member } = message;
    write(
      socket,
      encodeMessage(
        problem
          ? {
              ...answer,
              type: MESSAGE.error,
              error: "org.freedesktop.DBus.Error.Failed",
              signature: "s",
              body: [problem],
            }
          : {
              ...answer,
              type: MESSAGE.reply,
              ...(message.interface !== "org.freedesktop.DBus.Properties"
                ? {}
                : member === "GetAll"
                  ? { signature: "a{sv}", body: [properties] }
                  : { signature: "v", body: [new Variant("as", interfaces)] }),
            },
      ),
    );
  });
  return { hear: admission(socket, keys, () => {}, hear), files };
}

/** A socket that is read here. */
interface Heard {
  readonly role: SocketRole;
  readonly hear: (bytes: Uint8Array) => void;
  /** The files that came with what is not yet taken. */
  readonly files: number[];
}

function run({ sockets, keys }: WireStart): void {
  const buffer = new Uint8Array(256 * 1024);
  const open = new Map<number, Heard>(
    sockets.map(({ role, socket }): [number, Heard] => {
      if (role === "picture" || role === "sound")
        return [socket, { role, ...listener(socket, keys, role === "picture" ? [MAP] : []) }];
      const files: number[] = [];
      const hear =
        role === "bus"
          ? admission(
              socket,
              keys,
              () => {
                scope.postMessage({ type: "admitted" });
              },
              (bytes) => {
                scope.postMessage({ type: "message", bytes }, [bytes.buffer as ArrayBuffer]);
              },
            )
          : (bytes: Uint8Array) => {
              scope.postMessage({ type: "bytes", channel: role, bytes }, [
                bytes.buffer as ArrayBuffer,
              ]);
            };
      return [socket, { role, hear, files }];
    }),
  );
  while (open.size) {
    for (const socket of waitFor([...open.keys()])) {
      const held = open.get(socket);
      const came = receive(socket, buffer);
      if (!held || !came) continue;
      let over = came.size === 0;
      if (!over) {
        held.files.push(...came.files);
        try {
          held.hear(buffer.slice(0, came.size));
        } catch (error) {
          console.error(`[machine] ${held.role}:`, String(error));
          over = true;
        }
      }
      if (!over) continue;
      for (const file of held.files.splice(0)) closeSync(file);
      open.delete(socket);
      scope.postMessage({ type: "closed", role: held.role });
    }
    paint();
  }
  if (shared) unshareMemory(shared);
  scope.postMessage({ type: "ended" });
}

scope.onmessage = ({ data }) => {
  run(data);
};
