// The small pictures of neighbors' files, as the asking side sees them: a few
// requests at a time to each neighbor, for the files somebody still waits
// for, and an answer that is looked at before it is decoded. The neighbor may
// be anyone, so nothing in an answer is taken at its word.

import { decodedSize } from "../../../platform/drawing/picture-structure.ts";
import { YoreError } from "../../../std/errors.ts";
import { base64ToBytes } from "../../../std/internal/base64.ts";
import { mayHaveThumbnail, type ThumbnailAsk } from "../../files/internal/file-thumbnail.ts";
import { MAX_THUMBNAIL_BYTES, THUMBNAIL_SIZES, THUMBNAIL_TYPE } from "./protocol.ts";

/** Requests a neighbor has from us at once. */
const AT_ONCE = 3;
const KEPT = 128;

export interface ThumbnailTransport {
  /** The neighbor's connection now, null when it is gone. One that left and
   *  came back is another. */
  connection(pubkey: string): string | symbol | null;
  /** Asks it once; always settles. */
  send(
    pubkey: string,
    path: string,
    px: number,
  ): Promise<{ readonly ok: boolean; readonly error?: string; readonly data?: unknown }>;
}

interface Waiting {
  readonly path: string;
  readonly px: number;
  readonly ask: ThumbnailAsk;
  readonly resolve: (picture: Blob | null) => void;
  readonly reject: (error: Error) => void;
}

interface Neighbor {
  readonly connection: string | symbol;
  /** Whether it makes thumbnails: unknown until its first answer. */
  able: boolean | null;
  running: number;
  waiting: Waiting[];
}

const unavailable = (path: string, code: string) =>
  new YoreError(`No thumbnail of ${path} now`, code);

/** The offered size for a square of `px`: the next one up, or the largest. */
export function offeredSize(px: number): number {
  return THUMBNAIL_SIZES.find((size) => size >= px) ?? Math.max(...THUMBNAIL_SIZES);
}

/** The picture in an answer for a `px` square, or null when there is none or
 *  it is not what was asked for: one JPEG, short, and no larger than the
 *  square whichever way it is read. */
export function pictureIn(data: unknown, px: number): Blob | null {
  if (!data || typeof data !== "object") return null;
  const { type, bytes: text } = data as { type?: unknown; bytes?: unknown };
  if (type !== THUMBNAIL_TYPE || typeof text !== "string") return null;
  if (text.length > Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4) return null;
  try {
    const bytes = base64ToBytes(text);
    if (bytes.length > MAX_THUMBNAIL_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    const size = decodedSize(bytes);
    if (!size || size.width < 1 || size.height < 1 || size.width > px || size.height > px)
      return null;
    return new Blob([bytes], { type: THUMBNAIL_TYPE });
  } catch {
    return null; // not base64, or a header that ends too soon
  }
}

export class ThumbnailClient {
  readonly #transport: ThumbnailTransport;
  readonly #neighbors = new Map<string, Neighbor>();
  /** By neighbor, path, version and size; the least recently used go first. */
  readonly #kept = new Map<string, Blob | null>();

  constructor(transport: ThumbnailTransport) {
    this.#transport = transport;
  }

  /** The picture, or null when this file has none. Rejects when there is no
   *  answer now: the neighbor is gone or busy, makes no thumbnails, or nobody
   *  waits any more. */
  get(pubkey: string, path: string, ask: ThumbnailAsk): Promise<Blob | null> {
    if (!mayHaveThumbnail(ask.type)) return Promise.resolve(null);
    const px = offeredSize(ask.px);
    const key = this.#key(pubkey, path, ask, px);
    const kept = this.#kept.get(key);
    if (kept !== undefined) {
      this.#keep(key, kept);
      return Promise.resolve(kept);
    }
    const connection = this.#transport.connection(pubkey);
    if (connection === null) return Promise.reject(unavailable(path, "EOFFLINE"));
    let neighbor = this.#neighbors.get(pubkey);
    if (neighbor?.connection !== connection) {
      this.#drop(pubkey);
      neighbor = { connection, able: null, running: 0, waiting: [] };
      this.#neighbors.set(pubkey, neighbor);
    }
    if (neighbor.able === false) return Promise.reject(unavailable(path, "ENOTSUP"));
    if (ask.signal.aborted) return Promise.reject(unavailable(path, "ECANCELLED"));
    const { waiting } = neighbor;
    const answer = new Promise<Blob | null>((resolve, reject) => {
      const one: Waiting = { path, px, ask, resolve, reject };
      waiting.push(one);
      ask.signal.addEventListener(
        "abort",
        () => {
          const at = waiting.indexOf(one);
          if (at < 0) return;
          waiting.splice(at, 1);
          reject(unavailable(path, "ECANCELLED"));
        },
        { once: true },
      );
    });
    this.#pump(pubkey, neighbor);
    return answer;
  }

  /** Lets go of a neighbor that left, or that this desktop disconnected. */
  forget(pubkey: string): void {
    for (const key of this.#kept.keys()) if (key.startsWith(`${pubkey}|`)) this.#kept.delete(key);
    // Whether it makes thumbnails stays known while its connection lasts.
    const neighbor = this.#neighbors.get(pubkey);
    if (neighbor && this.#transport.connection(pubkey) === neighbor.connection)
      this.#refuse(neighbor, "EOFFLINE");
    else this.#drop(pubkey);
  }

  clear(): void {
    for (const pubkey of this.#neighbors.keys()) this.#drop(pubkey);
    this.#kept.clear();
  }

  #key(pubkey: string, path: string, ask: ThumbnailAsk, px: number): string {
    return [pubkey, path, ask.modifiedAt ?? "", ask.size ?? "", px].join("|");
  }

  #keep(key: string, picture: Blob | null): void {
    this.#kept.delete(key);
    this.#kept.set(key, picture);
    for (const oldest of this.#kept.keys()) {
      if (this.#kept.size <= KEPT) break;
      this.#kept.delete(oldest);
    }
  }

  #refuse(neighbor: Neighbor, code: string): void {
    for (const one of neighbor.waiting.splice(0)) one.reject(unavailable(one.path, code));
  }

  #drop(pubkey: string): void {
    const neighbor = this.#neighbors.get(pubkey);
    this.#neighbors.delete(pubkey);
    if (neighbor) this.#refuse(neighbor, "EOFFLINE");
  }

  #pump(pubkey: string, neighbor: Neighbor): void {
    // One request until it has shown that it knows the question.
    while (neighbor.running < (neighbor.able ? AT_ONCE : 1)) {
      const one = neighbor.waiting.shift();
      if (!one) return;
      neighbor.running++;
      void this.#ask(pubkey, neighbor, one)
        .then(one.resolve, one.reject)
        .finally(() => {
          neighbor.running--;
          this.#pump(pubkey, neighbor);
        });
    }
  }

  async #ask(pubkey: string, neighbor: Neighbor, one: Waiting): Promise<Blob | null> {
    const { path, px, ask } = one;
    const answer = await this.#transport.send(pubkey, path, px);
    if (!answer.ok) {
      const code = answer.error || "EIO";
      if (code === "EINVAL" || code === "ENOTSUP") {
        neighbor.able = false;
        this.#refuse(neighbor, "ENOTSUP");
      } else if (code === "ETIMEDOUT" || code === "EOFFLINE") this.#refuse(neighbor, code);
      // One that has drawn for us is only full; one that never has may have
      // just started, and the rest would hear the same.
      else if (code === "EBUSY" && !neighbor.able) this.#refuse(neighbor, code);
      throw unavailable(path, code);
    }
    neighbor.able = true;
    const picture = pictureIn(answer.data, px);
    // Of the version that was asked for: a file that changed meanwhile is
    // asked for again once its new listing is here.
    const { modifiedAt, size } = (answer.data ?? {}) as { modifiedAt?: unknown; size?: unknown };
    const same =
      answer.data === null ||
      (modifiedAt === ask.modifiedAt && (ask.size === undefined || size === ask.size));
    if (same && this.#neighbors.get(pubkey) === neighbor)
      this.#keep(this.#key(pubkey, path, ask, px), picture);
    return picture;
  }
}
