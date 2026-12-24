// Decoding in a process of its own: `yore-media` (ffmpeg/apart.c), one for each
// film and each sound (and one for pictures, `pictures-apart.ts`). What is in a file may bring a decoder down, or make it do
// something else; it must not be the desktop that falls, or that does it. The
// kernel lets that process read the file and talk to this one, no more.
//
// What it says is not trusted either: an answer that nobody asked for, or of no
// possible size, is the end of it.
import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AudioDecoder } from "../audio/decoder-client.ts";
import type { AudioFormat } from "../audio/decoder-protocol.ts";
import type { AwaitedFilm, FilmFormat, FilmPicture, FilmSource } from "../film.ts";

/** Beside the runtime, in the folder of the shared libraries. */
export function mediaHelper(): string {
  return process.env["YORE_MEDIA_HELPER"] ?? join(dirname(process.execPath), "yore-media");
}

export interface ApartOptions {
  /** The program and its first words, for a test. */
  readonly helper?: readonly [program: string, ...words: string[]];
  /** Where what is no file yet is put while it is opened. */
  readonly folder?: string;
}

// The numbers of apart.c.
const SHOWN = 1;
const SEEK = 2;
const FIT = 3;
const READ = 4;
const OPEN = 1;
export const PICTURE = 2;
const OVER = 3;
export const FAILED = 4;
const SOUND = 5;
const DONE = 6;

const HEAD_BYTES = 64;
/** No picture is larger than 8K, in either direction. */
const MOST_PICTURE_BYTES = 8192 * 4352 * 4;
const MOST_WORDS = 4096;

interface Answer {
  readonly what: number;
  readonly values: Float64Array;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** A file to give to the helper, which opens none itself. */
async function openSource(source: FilmSource, folder: string): Promise<FileHandle> {
  // One that nobody writes into would keep whoever opens it waiting.
  if (typeof source === "string") return open(source, constants.O_RDONLY | constants.O_NONBLOCK);
  const own = await mkdtemp(join(folder, "yore-media-"));
  let file: FileHandle | null = null;
  try {
    file = await open(join(own, "file"), "wx+", 0o600);
    await file.writeFile(source);
    // It has no name from here on, and is gone with whoever reads it last.
    await rm(own, { recursive: true });
    return file;
  } catch (error) {
    await file?.close();
    await rm(own, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** Puts what comes in pieces together again. `room` gives the place for the
 *  bytes that follow a head, and throws when they are not what was asked for. */
export function answerReader(
  room: (what: number, values: Float64Array, bytes: number) => Uint8Array<ArrayBuffer>,
  heard: (answer: Answer) => void,
): (piece: Uint8Array) => void {
  const head = new Uint8Array(HEAD_BYTES);
  const numbers = new Float64Array(head.buffer);
  let read = 0;
  let body: Uint8Array<ArrayBuffer> | null = null;
  let values = new Float64Array(6);
  let what = 0;
  return (piece) => {
    let at = 0;
    while (at < piece.length || (body !== null && read === body.length)) {
      const into: Uint8Array = body ?? head;
      const count = Math.min(into.length - read, piece.length - at);
      into.set(piece.subarray(at, at + count), read);
      read += count;
      at += count;
      if (read < into.length) return;
      read = 0;
      if (body === null) {
        what = numbers[0] ?? 0;
        values = numbers.slice(1, 7);
        const bytes = numbers[7] ?? 0;
        if (!Number.isSafeInteger(bytes) || bytes < 0)
          throw new Error("The decoder said something that makes no sense");
        body = room(what, values, bytes);
      } else {
        const bytes = body;
        body = null;
        heard({ what, values, bytes });
      }
    }
  };
}

interface Apart {
  ask(what: number, a?: number, b?: number, c?: number): void;
  /** The bytes that follow a question. */
  send(bytes: Uint8Array): void;
  close(): void;
}

/** Starts a helper, for `source` where all it is asked is about one. `failed` is
 *  called once at most, and not after `close`. What is asked before it runs waits
 *  for it. */
export function decodeApart(
  work: "film" | "sound" | "pictures",
  source: FilmSource | null,
  { helper = [mediaHelper()], folder = "/var/tmp" }: ApartOptions,
  room: (what: number, values: Float64Array, bytes: number) => Uint8Array<ArrayBuffer>,
  heard: (answer: Answer) => void,
  failed: (error: Error) => void,
): Apart {
  let child: ChildProcess | null = null;
  let waiting: Uint8Array[] = [];
  let over = false;
  const close = () => {
    over = true;
    waiting = [];
    child?.kill("SIGKILL");
  };
  const fail = (error: unknown) => {
    if (over) return;
    close();
    failed(error instanceof Error ? error : new Error(String(error)));
  };
  const read = answerReader(
    (what, values, bytes) => {
      if (what !== FAILED) return room(what, values, bytes);
      if (bytes > MOST_WORDS) throw new Error("The decoder failed, and says too much about it");
      return new Uint8Array(bytes);
    },
    (answer) => {
      heard(answer);
    },
  );
  const start = async () => {
    const file = source === null ? null : await openSource(source, folder);
    try {
      if (over) return;
      const [program, ...words] = helper;
      // (The kernel ends it with the thread that starts it, which has to be one
      // that stays: the program's own, no worker's.)
      const started = spawn(program, [...words, work], {
        env: {},
        stdio: ["pipe", "pipe", "ignore", ...(file ? [file.fd] : [])],
      });
      child = started;
      started.on("error", fail);
      const { stdin, stdout } = started;
      if (!stdin || !stdout) throw new Error("The decoder has nobody to talk to");
      // Asked while it ends: `close` says so.
      stdin.on("error", () => {});
      stdout.on("data", (piece: Uint8Array) => {
        if (over) return;
        try {
          read(piece);
        } catch (error) {
          fail(error);
        }
      });
      started.on("close", () => {
        fail(new Error("The decoder stopped"));
      });
      for (const question of waiting) stdin.write(question);
      waiting = [];
    } finally {
      await file?.close();
    }
  };
  start().catch(fail);
  const send = (bytes: Uint8Array) => {
    if (over) return;
    if (child?.stdin) child.stdin.write(bytes);
    else waiting.push(bytes);
  };
  return {
    ask(what, a = 0, b = 0, c = 0) {
      send(new Uint8Array(new Float64Array([what, a, b, c]).buffer));
    },
    send,
    close,
  };
}

export const answerWords = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

// ── A film ─────────────────────────────────────────────────────────────────

/** How many pictures are here before they are due. The decoder has as many
 *  again. */
const AHEAD = 3;

interface Kept extends FilmPicture {
  readonly pixels: Uint8Array<ArrayBuffer>;
  /** Due whatever its time: the first there is, and the first after a jump. */
  readonly fresh: boolean;
  readonly jumps: number;
}

export function openApartFilm(source: FilmSource, options: ApartOptions = {}): AwaitedFilm {
  if (!source.length) throw new Error("The film is empty");
  let known: FilmFormat | null = null;
  let failure: Error | null = null;
  let closed = false;
  let ahead: Kept[] = [];
  let shown: Kept | null = null;
  /** The room of pictures that are done with. */
  let spare: Uint8Array<ArrayBuffer>[] = [];
  let jumps = 0;
  /** The film ended, that many jumps in. */
  let ended = -1;
  let told: (() => void)[] = [];
  const tell = () => {
    const all = told;
    told = [];
    for (const one of all) one();
  };
  const give = (picture: Kept | null) => {
    if (picture && spare.length < 2) spare.push(picture.pixels);
  };
  const apart = decodeApart(
    "film",
    source,
    options,
    (what, values, bytes) => {
      if (what !== PICTURE) {
        if (bytes) throw new Error("The decoder said something that makes no sense");
        return new Uint8Array(0);
      }
      const [width = 0, height = 0, stride = 0] = values;
      const whole = [width, height, stride].every((value) => Number.isInteger(value) && value > 0);
      if (!whole || stride < width * 4 || stride * height !== bytes || bytes > MOST_PICTURE_BYTES)
        throw new Error("The decoder made a picture of no possible size");
      const at = spare.findIndex((room) => room.length === bytes);
      const [room] = at < 0 ? [] : spare.splice(at, 1);
      // What is left is of another size, which nothing has any more.
      if (!room) spare = [];
      return room ?? new Uint8Array(bytes);
    },
    ({ what, values, bytes }) => {
      if (what === OPEN) {
        const [width = 0, height = 0, duration = 0, sound = 0] = values;
        if (!(width >= 1 && height >= 1)) throw new Error("The film has no size");
        const lasts = duration > 0 && Number.isFinite(duration) ? duration : 0;
        known ??= { width, height, duration: lasts, sound: sound !== 0 };
      } else if (what === PICTURE) {
        const [width = 0, height = 0, stride = 0, at = 0, fresh = 0, of = 0] = values;
        if (ahead.length >= AHEAD) throw new Error("The decoder sends what nobody asked for");
        const time = Number.isFinite(at) ? at : 0;
        ahead.push({
          width,
          height,
          stride,
          at: time,
          pixels: bytes,
          fresh: fresh !== 0,
          jumps: of,
        });
      } else if (what === OVER) {
        ended = values[0] ?? 0;
      } else if (what === FAILED) {
        throw new Error(answerWords(bytes));
      }
      tell();
    },
    (error) => {
      failure = error;
      tell();
    },
  );
  const unclosed = () => {
    if (closed) throw new Error("The film is closed");
  };
  // What only asks for something does not say that the helper is gone: it is
  // called where a picture is drawn. Whoever wants an answer is told.
  const live = () => {
    unclosed();
    if (failure) throw failure;
  };
  const isOver = () => ended === jumps && ahead.length === 0;
  /** Lets go of those from before a jump, but for the answer to one: somebody
   *  who drags along the film sees where they are. */
  const sweep = (clock: number) => {
    const wanted = ahead.filter((picture) => picture.fresh || picture.jumps === jumps);
    const gone = ahead.length - wanted.length;
    if (!gone) return;
    for (const picture of ahead) if (!wanted.includes(picture)) give(picture);
    ahead = wanted;
    apart.ask(SHOWN, gone, clock);
  };
  apart.ask(SHOWN, AHEAD, 0);
  return {
    format() {
      live();
      return known;
    },
    take(clock) {
      live();
      sweep(clock);
      let taken = 0;
      for (let next = ahead[0]; next; next = ahead[0]) {
        if (!next.fresh && next.at > clock) break;
        ahead.shift();
        give(shown);
        shown = next;
        taken++;
      }
      if (!taken) return null;
      apart.ask(SHOWN, taken, clock);
      return shown;
    },
    next: () => ahead[0]?.at ?? null,
    over() {
      live();
      return isOver();
    },
    seek(seconds) {
      unclosed();
      jumps++;
      apart.ask(SEEK, seconds);
      sweep(seconds);
    },
    fit(width, height, cover) {
      unclosed();
      apart.ask(
        FIT,
        Math.max(1, Math.round(width)),
        Math.max(1, Math.round(height)),
        cover ? 1 : 0,
      );
    },
    async made(ms) {
      const wait = { over: false };
      const timer = setTimeout(() => {
        wait.over = true;
        tell();
      }, ms);
      try {
        for (;;) {
          live();
          if (ahead.some((picture) => picture.jumps === jumps)) return true;
          if (wait.over || isOver()) return false;
          await new Promise<void>((resolve) => told.push(resolve));
        }
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      ahead = [];
      spare = [];
      shown = null;
      apart.close();
      tell();
    },
  };
}

// ── A sound ────────────────────────────────────────────────────────────────

const MOST_FRAMES = 8192;
const MOST_CHANNELS = 8;

/** `createAudioDecoder` of the same sound, apart. */
export function openApartSound(
  source: ArrayBuffer | string,
  options: ApartOptions = {},
): AudioDecoder {
  let failure: Error | null = null;
  let closed = false;
  let channels = 0;
  let duration = 0;
  // It answers in the order it is asked, the opening first.
  const pending: { resolve(answer: Answer): void; reject(error: Error): void }[] = [];
  const fail = (error: Error) => {
    failure = error;
    for (const one of pending.splice(0)) one.reject(error);
  };
  const answer = () =>
    new Promise<Answer>((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  const opened = answer();
  const apart = decodeApart(
    "sound",
    typeof source === "string" ? source : new Uint8Array(source),
    options,
    (what, values, bytes) => {
      const frames = what === SOUND ? (values[0] ?? 0) : 0;
      if (!Number.isInteger(frames) || frames < 0 || frames > MOST_FRAMES)
        throw new Error("The decoder made more sound than was asked for");
      if (bytes !== frames * channels * 4)
        throw new Error("The decoder said something that makes no sense");
      return new Uint8Array(bytes);
    },
    (heard) => {
      const next = pending.shift();
      if (!next) throw new Error("The decoder says what nobody asked for");
      if (heard.what === FAILED) next.reject(new Error(answerWords(heard.bytes)));
      else next.resolve(heard);
    },
    fail,
  );
  const ready = opened.then(({ what, values }): AudioFormat => {
    const [rate = 0, count = 0, lasts = 0] = values;
    const possible =
      what === OPEN && rate >= 4000 && rate <= 192_000 && Number.isInteger(count) && count >= 1;
    if (!possible || count > MOST_CHANNELS) throw new Error("Unsupported audio format");
    channels = count;
    duration = lasts > 0 && Number.isFinite(lasts) ? lasts : 0;
    return { sampleRate: rate, channels, duration };
  });
  // An owner may retire while opening, before it has awaited metadata.
  void ready.catch(() => {});
  const ask = async (what: number, value: number, wanted: number): Promise<Answer> => {
    await ready;
    if (closed) throw new Error("Audio decoder closed");
    if (failure) throw failure;
    const said = answer();
    apart.ask(what, value);
    const heard = await said;
    if (heard.what !== wanted) throw new Error("The decoder answered something else");
    return heard;
  };
  return {
    ready,
    async read(frames) {
      if (!Number.isInteger(frames) || frames < 1 || frames > MOST_FRAMES)
        throw new RangeError("Invalid audio read size");
      const { values, bytes } = await ask(READ, frames, SOUND);
      const count = values[0] ?? 0;
      const samples = new Float32Array(bytes.buffer);
      return Array.from({ length: channels }, (_, channel) => {
        const pcm = new Float32Array(count);
        for (let i = 0; i < count; i++) pcm[i] = samples[i * channels + channel] ?? 0;
        return pcm;
      });
    },
    async seek(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError("Invalid audio seek");
      await ask(SEEK, duration > 0 ? Math.min(duration, seconds) : seconds, DONE);
      return undefined;
    },
    dispose() {
      if (!closed) {
        closed = true;
        apart.close();
        fail(new Error("Audio decoder closed"));
      }
      return Promise.resolve();
    },
  };
}
