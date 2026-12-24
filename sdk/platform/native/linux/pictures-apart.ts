// The pictures of other programs (icons, a notification's cover, a tray icon),
// read in a process of its own: `yore-media pictures` (ffmpeg/picture.c). Whoever
// may name a file to the desktop may have made it, too, and what is in a file may
// bring a decoder down.
//
// Icons come by the dozen, so one process reads them one after another. It ends
// when nothing was asked of it for a while.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { CanvasPixels } from "../../renderer/types.ts";
import { answerWords, decodeApart, FAILED, PICTURE, type ApartOptions } from "./apart.ts";

/** Of a picture's file. */
const MOST_FILE_BYTES = 16 << 20;
/** How large one is shown at most, each way (ffmpeg/picture.c). */
const MOST_SHOWN = 1024;
/** Of all the pictures that wait for their turn. */
const MOST_WAITING_BYTES = 64 << 20;
const DRAW = 5;
const LIMIT_MS = 5000;
const IDLE_MS = 2000;

/** The file of a picture that another program names. It names what it likes: a
 *  device that never ends, or a pipe that nobody writes into, is no picture. */
export async function readPictureFile(path: string): Promise<Uint8Array> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const about = await file.stat();
    if (!about.isFile()) throw new Error("That is no file");
    if (about.size > MOST_FILE_BYTES) throw new Error("The file is too large for a picture");
    const bytes = new Uint8Array(about.size);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}

export interface PictureReader {
  /** The picture in `bytes`, no more than `size` pixels across. */
  read(bytes: Uint8Array, size: number): Promise<CanvasPixels>;
  close(): void;
}

export function createPictureReader(
  options: ApartOptions & { readonly limitMs?: number; readonly idleMs?: number } = {},
): PictureReader {
  const { limitMs = LIMIT_MS, idleMs = IDLE_MS } = options;
  interface Wanted {
    readonly bytes: Uint8Array;
    readonly size: number;
    resolve(picture: CanvasPixels): void;
    reject(error: Error): void;
  }
  let wanted: Wanted | null = null;
  let helper: ReturnType<typeof decodeApart> | null = null;
  /** The helper has read something. */
  let used = false;
  let waiting = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<unknown> = Promise.resolve();
  let closed = false;

  const end = (error: Error) => {
    helper?.close();
    helper = null;
    used = false;
    wanted?.reject(error);
    wanted = null;
  };
  const ask = ({ bytes, size }: Wanted) => {
    helper ??= start();
    helper.ask(DRAW, bytes.length, size);
    helper.send(bytes);
  };
  const fell = (error: Error) => {
    // It may be the picture before that broke it: a new one is asked once more.
    const again = used ? wanted : null;
    if (!again) {
      end(error);
      return;
    }
    helper = null;
    used = false;
    ask(again);
  };
  const start = (): ReturnType<typeof decodeApart> =>
    decodeApart(
      "pictures",
      null,
      options,
      (what, [width = 0, height = 0], bytes) => {
        const most = wanted?.size ?? 0;
        const possible = [width, height].every(
          (side) => Number.isInteger(side) && side >= 1 && side <= most,
        );
        if (what !== PICTURE || !possible || bytes !== width * height * 4)
          throw new Error("The decoder made a picture of no possible size");
        return new Uint8Array(bytes);
      },
      ({ what, values: [width = 0, height = 0], bytes }) => {
        const one = wanted;
        if (!one) throw new Error("The decoder says what nobody asked for");
        wanted = null;
        used = true;
        if (what === FAILED) one.reject(new Error(answerWords(bytes)));
        else one.resolve({ width, height, data: new Uint8ClampedArray(bytes.buffer) });
      },
      fell,
    );
  const draw = async (bytes: Uint8Array, size: number): Promise<CanvasPixels> => {
    if (closed) throw new Error("No pictures are read any more");
    clearTimeout(idle);
    let limit: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<CanvasPixels>((resolve, reject) => {
        wanted = { bytes, size, resolve, reject };
        limit = setTimeout(() => {
          end(new Error("The picture took too long"));
        }, limitMs);
        ask(wanted);
      });
    } finally {
      clearTimeout(limit);
      idle = setTimeout(() => {
        end(new Error("Nothing was asked for"));
      }, idleMs);
    }
  };

  return {
    read(bytes, size) {
      if (!bytes.length || bytes.length > MOST_FILE_BYTES)
        return Promise.reject(new Error("The picture is empty, or too large"));
      if (waiting + bytes.length > MOST_WAITING_BYTES)
        return Promise.reject(new Error("Too many pictures are waiting"));
      waiting += bytes.length;
      const across = Math.min(MOST_SHOWN, Math.max(1, Math.round(size)));
      const drawn = last
        .then(() => draw(bytes, across))
        .finally(() => {
          waiting -= bytes.length;
        });
      last = drawn.catch(() => {});
      return drawn;
    },
    close() {
      closed = true;
      clearTimeout(idle);
      end(new Error("No pictures are read any more"));
    },
  };
}
