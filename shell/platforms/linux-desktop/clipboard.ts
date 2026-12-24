// The desktop's part of the clipboard: what it copies is there for every
// program, and it pastes what they copied. It also keeps a copy of what a
// program copied, and offers that once the program is gone: closing a window
// does not empty the clipboard.
import { closeSync, readSync } from "node:fs";
import type { ClipboardData, ClipboardHost } from "../../../sdk/platform/clipboard.ts";
import type { WaylandServer } from "../../../sdk/platform/native/linux/wayland/server.ts";

const TEXT = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "TEXT", "STRING"];
const HTML = "text/html";
const PNG = "image/png";
/** What is kept for after its program: enough to paste it anywhere. */
const KEPT = [HTML, PNG, "text/uri-list"];
const KEPT_BYTES = 64 * 1024 * 1024;
/** A password manager's way to say that nobody should keep this. */
const SECRET = "x-kde-passwordManagerHint";

/** How long a program may take to give what it copied: while the desktop
 *  waits for it, and while it does not. */
const WAIT_MS = 300;
const PATIENT_MS = 5000;
/** How much later than word of it a copied secret may come. */
const COMES_MS = 1000;
const PASTED_BYTES = 256 * 1024 * 1024;

export interface LinuxClipboard {
  readonly host: ClipboardHost;
  /** At once, for a text field of the desktop's own. */
  readText(): string | null;
  writeText(text: string): boolean;
  /** Hears each text that is copied, by a program or the desktop, as it is
   *  copied; what it is comes when the program gives it, and null when it does
   *  not, or something else was copied since. Not for a password a program says
   *  is one. */
  onText(listener: (text: Promise<string | null>) => void): () => void;
  /** Puts text there that somebody else's clipboard had: no news to them. */
  bring(text: string): boolean;
  /** A program copied something, or (null) left with what it had copied. */
  copied(types: readonly string[] | null): void;
  /** The secret a program has just copied, one with a password manager's hint,
   *  is gone after `ms` unless something else was copied by then. Nothing else
   *  is ever taken for it. */
  forget(ms: number): void;
}

export function createLinuxClipboard(
  server: () => Pick<WaylandServer, "copy" | "clipboardTypes" | "paste">,
): LinuxClipboard {
  let kept: ReadonlyMap<string, Uint8Array> = new Map();
  const listeners = new Set<(text: Promise<string | null>) => void>();
  const tell = (text: Promise<string | null>) => {
    for (const listener of Array.from(listeners)) listener(text);
  };
  let turn = 0;
  /** The copied secret: the turn it was copied in (null: not heard of yet), and
   *  until when word of it may still come. */
  let secret: {
    turn: number | null;
    until: number;
    gone: ReturnType<typeof setTimeout>;
  } | null = null;

  /** Reads `mime` to its end; each step waits for more, or says when to give
   *  up. */
  function* read(mime: string, most: number): Generator<void, Uint8Array | null, boolean> {
    const from = server().paste(mime);
    if (from === null) return null;
    const parts: Uint8Array[] = [];
    let total = 0;
    const room = new Uint8Array(256 * 1024);
    try {
      for (;;) {
        let count: number;
        try {
          count = readSync(from, room);
        } catch (error) {
          if ((error as { code?: unknown }).code !== "EAGAIN") return null;
          // On its own: the browser's transpiler refuses a bare `(yield)`.
          const more = yield;
          if (!more) return null;
          continue;
        }
        if (count === 0) break;
        total += count;
        if (total > most) return null;
        parts.push(room.slice(0, count));
      }
    } finally {
      closeSync(from);
    }
    const whole = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      whole.set(part, at);
      at += part.length;
    }
    return whole;
  }

  function readNow(mime: string): Uint8Array | null {
    const until = performance.now() + WAIT_MS;
    const reading = read(mime, PASTED_BYTES);
    let step = reading.next(true);
    while (!step.done) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
      step = reading.next(performance.now() < until);
    }
    return step.value;
  }

  async function readSoon(mime: string, most = PASTED_BYTES): Promise<Uint8Array | null> {
    const until = performance.now() + PATIENT_MS;
    const reading = read(mime, most);
    let step = reading.next(true);
    while (!step.done) {
      await new Promise((resolve) => setTimeout(resolve, 4));
      step = reading.next(performance.now() < until);
    }
    return step.value;
  }

  const textOf = (types: readonly string[]) => TEXT.find((type) => types.includes(type));
  const textType = () => textOf(server().clipboardTypes());
  const decode = (bytes: Uint8Array | null) =>
    bytes === null ? null : new TextDecoder().decode(bytes);

  async function text(): Promise<string | null> {
    const type = textType();
    return type === undefined ? null : decode(await readSoon(type));
  }

  function write({ text: plain, html, mimes }: ClipboardData): boolean {
    const data = new Map<string, Uint8Array>(Object.entries(mimes ?? {}));
    if (plain !== undefined) {
      const bytes = new TextEncoder().encode(plain);
      for (const type of TEXT) data.set(type, bytes);
    }
    if (html) data.set(HTML, new TextEncoder().encode(html));
    if (!data.size) return false;
    turn++;
    kept = new Map();
    server().copy(data);
    return true;
  }
  function writeOwn(data: ClipboardData): boolean {
    if (!write(data)) return false;
    if (data.text && !data.mimes?.[SECRET]) tell(Promise.resolve(data.text));
    return true;
  }

  const has = (type: string) => server().clipboardTypes().includes(type);

  return {
    host: {
      readText: text,
      async readRich() {
        const html = has(HTML) ? decode(await readSoon(HTML)) : null;
        const plain = await text();
        return plain === null ? null : { text: plain, html: html ?? "" };
      },
      writeText: (value) => Promise.resolve(writeOwn({ text: value })),
      writeRich: (value, html) => Promise.resolve(writeOwn({ text: value, html })),
      readImage: () => (has(PNG) ? readSoon(PNG) : Promise.resolve(null)),
      writeImage: (png) => Promise.resolve(write({ mimes: { [PNG]: png } })),
      async readData() {
        const plain = await text();
        const html = has(HTML) ? decode(await readSoon(HTML)) : null;
        const png = has(PNG) ? await readSoon(PNG) : null;
        if (!plain && !html && !png?.length) return null;
        return {
          ...(plain ? { text: plain } : {}),
          ...(html ? { html } : {}),
          ...(png?.length ? { mimes: { [PNG]: png } } : {}),
        };
      },
      writeData: (data) => Promise.resolve(writeOwn(data)),
      holdsSecret: () => Promise.resolve(has(SECRET)),
    },
    readText() {
      const type = textType();
      return type === undefined ? null : decode(readNow(type));
    },
    writeText: (value) => writeOwn({ text: value }),
    onText(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bring: (value) => write({ text: value }),
    copied(types) {
      const mine = ++turn;
      if (types === null) {
        if (kept.size) server().copy(kept);
        return;
      }
      kept = new Map();
      if (types.includes(SECRET)) {
        if (secret && performance.now() < secret.until) {
          // This is the one it was told of.
          secret.until = 0;
          secret.turn = mine;
        }
        return;
      }
      const plain = textOf(types);
      let given: (text: string | null) => void = () => {};
      if (plain !== undefined)
        tell(
          new Promise((resolve) => {
            given = resolve;
          }),
        );
      void (async () => {
        const found = new Map<string, Uint8Array>();
        let room = KEPT_BYTES;
        for (const type of [plain, ...KEPT]) {
          if (type === undefined || !types.includes(type)) continue;
          const data = await readSoon(type, room).catch(() => null);
          if (mine !== turn) {
            given(null);
            return;
          }
          if (type === plain) given(decode(data));
          if (!data) continue;
          room -= data.length;
          for (const name of type === plain ? TEXT : [type]) found.set(name, data);
        }
        kept = found;
      })();
    },
    forget(ms) {
      clearTimeout(secret?.gone);
      const mine = {
        turn: has(SECRET) ? turn : null,
        until: performance.now() + COMES_MS,
        gone: setTimeout(gone, ms),
      };
      secret = mine;
      function gone() {
        if (secret !== mine) return;
        secret = null;
        if (mine.turn !== turn) return;
        turn++;
        server().copy(new Map());
      }
    },
  };
}
