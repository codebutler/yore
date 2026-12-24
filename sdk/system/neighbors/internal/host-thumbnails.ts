// Small pictures of this computer's files for the neighbors who may read
// them (KIND_THUMBNAIL). One is made only once its turn has come and the file
// has passed the same check as a read of it, a few at a time however many
// neighbors ask, each neighbor in turn, and kept for the next who does. A key
// costs nothing, so a turn of one's own is for people this user knows: all
// others together have one place, and never come before them. Who draws it is
// the desktop's to say (useThumbnailMaker), as is that nobody will.

import { DrawingOverrun, NoRoomToDraw } from "../../../platform/thumbnails.ts";
import { bytesToBase64 } from "../../../std/internal/base64.ts";
import { mayHaveThumbnail } from "../../files/internal/file-thumbnail.ts";
import {
  MAX_THUMBNAIL_BYTES,
  THUMBNAIL_SIZES,
  THUMBNAIL_TIMEOUT_MS,
  THUMBNAIL_TYPE,
} from "./protocol.ts";

/** A file of this computer's, by its path here. */
export interface HostFile {
  readonly path: string;
  readonly type: string;
  readonly id?: string;
  readonly modifiedAt?: number;
  readonly size?: number;
}

/** Draws a file as a THUMBNAIL_TYPE picture that fits a `px` square, at most
 *  MAX_THUMBNAIL_BYTES long, or null when it has none. It limits what it
 *  reads and unpacks: the file may be one a neighbor left here. Fails with a
 *  DrawingOverrun when that took too long, or broke what drew it, and with
 *  NoRoomToDraw when it was ended for want of memory. */
export type ThumbnailMaker = (file: HostFile, px: number) => Promise<Uint8Array | null>;

/** Who draws: "later" while that is not settled (a desktop that starts),
 *  "none" where nobody will. */
export type ThumbnailSource = ThumbnailMaker | "later" | "none";

const later = () => "later" as const;
let source: () => ThumbnailSource = later;

/** Says who draws. A process that shares files and will never draw says
 *  "none": until somebody has said, neighbors hear that it is busy. */
export function useThumbnailMaker(current: () => ThumbnailSource): () => void {
  source = current;
  return () => {
    if (source === current) source = later;
  };
}

/** What a neighbor hears where nobody draws now. */
const refusal = (who: "later" | "none"): Answer => ({
  ok: false,
  error: who === "none" ? "ENOTSUP" : "EBUSY",
});

type Answer = { ok: true; data: unknown } | { ok: false; error: string };

export interface ThumbnailRequest {
  /** The connection it came by. */
  readonly peer: string;
  /** Who that is. Coming back by another connection, it is still them. */
  readonly who: string;
  /** Whether this user knows them, and not only their key. */
  readonly known: boolean;
  /** What the peer sent with it. */
  readonly payload: unknown;
  /** The file, if the peer may read it at the moment this is called. */
  file(): Promise<{ ok: true; file: HostFile } | { ok: false; error: string }>;
  respond(answer: Answer): void;
}

const RUNNING = 2;
const WAITING_PER_PEER = 8;
const WAITING = 64;
/** All whom the user does not know, together. */
const WAITING_STRANGERS = 32;
const KEPT = 200;
/** A file that could not be drawn is not tried again for this long. */
const FAILED_MS = 60_000;
/** A neighbor whose file took too long to draw is not drawn for this long. */
const REST_MS = 30_000;
/** Neighbors whose last turn is remembered. */
const REMEMBERED = 200;

interface Waiting {
  readonly request: ThumbnailRequest;
  readonly px: number;
  readonly since: number;
  /** The peer is gone: it hears no answer. */
  left?: boolean;
}
/** Of the same neighbor, or by the same connection under another name. */
const sameNeighbor = (a: Waiting, b: ThumbnailRequest) =>
  a.request.who === b.who || a.request.peer === b.peer;
type Made = { readonly picture: string | null } | { readonly failedAt: number };

export class ThumbnailHost {
  readonly #now: () => number;
  #waiting: Waiting[] = [];
  /** Being made now, those of peers that left included: each neighbor has one
   *  at a time, by whatever connection. */
  readonly #running = new Set<Waiting>();
  readonly #made = new Map<string, Made>();
  /** When who last had a turn, the longest ago first. */
  readonly #served = new Map<string, number>();
  readonly #resting = new Map<string, number>();

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  ask(request: ThumbnailRequest): void {
    const { payload, who: neighbor } = request;
    const px = payload && typeof payload === "object" && "px" in payload ? payload.px : null;
    const who = source();
    if (typeof who === "string") request.respond(refusal(who));
    else if (typeof px !== "number" || !THUMBNAIL_SIZES.includes(px))
      request.respond({ ok: false, error: "ERANGE" });
    else if (
      this.#rests(neighbor) ||
      this.#waiting.length >= WAITING ||
      this.#waiting.filter((one) => sameNeighbor(one, request)).length >= WAITING_PER_PEER ||
      (!request.known &&
        this.#waiting.filter((one) => !one.request.known).length >= WAITING_STRANGERS)
    )
      request.respond({ ok: false, error: "EBUSY" });
    else {
      this.#waiting.push({ request, px, since: this.#now() });
      this.#pump();
    }
  }

  /** Drops what a peer that left was waiting for. */
  forget(peer: string): void {
    this.#waiting = this.#waiting.filter((one) => one.request.peer !== peer);
    for (const one of this.#running) if (one.request.peer === peer) one.left = true;
  }

  clear(): void {
    this.#waiting = [];
    this.#made.clear();
  }

  #rests(who: string): boolean {
    const until = this.#resting.get(who);
    if (until === undefined) return false;
    if (until > this.#now()) return true;
    this.#resting.delete(who);
    return false;
  }

  /** Takes whose turn it is, of those nothing is being made for: who had a
   *  turn the longest ago, or came the longest ago if they had none, and the
   *  oldest they wait for. People this user knows go first. */
  #turn(): Waiting | null {
    const running = [...this.#running];
    const free = ({ request }: Waiting) =>
      !running.some((one) => sameNeighbor(one, request) || (!one.request.known && !request.known));
    const last = (one: Waiting) => this.#served.get(one.request.who) ?? one.since;
    const before = (one: Waiting, other: Waiting) =>
      one.request.known === other.request.known ? last(one) < last(other) : one.request.known;
    let next: Waiting | null = null;
    for (const one of this.#waiting) if (free(one) && (!next || before(one, next))) next = one;
    if (!next) return null;
    this.#waiting.splice(this.#waiting.indexOf(next), 1);
    const { who } = next.request;
    this.#served.delete(who);
    this.#served.set(who, this.#now());
    for (const oldest of this.#served.keys()) {
      if (this.#served.size <= REMEMBERED) break;
      this.#served.delete(oldest);
    }
    return next;
  }

  /** Lets `who` wait: their file took all that a drawing may. */
  #rest(who: string): void {
    this.#resting.set(who, this.#now() + REST_MS);
    const theirs = this.#waiting.filter((one) => one.request.who === who);
    this.#waiting = this.#waiting.filter((one) => one.request.who !== who);
    for (const { request } of theirs) request.respond({ ok: false, error: "EBUSY" });
  }

  #pump(): void {
    // Whoever asked has stopped waiting for these.
    const oldest = this.#now() - THUMBNAIL_TIMEOUT_MS;
    this.#waiting = this.#waiting.filter((one) => one.since > oldest);
    while (this.#running.size < RUNNING) {
      const one = this.#turn();
      if (!one) return;
      this.#running.add(one);
      void this.#answer(one)
        .catch((error: unknown): Answer => {
          console.warn("[net-fs/host] thumbnail failed:", error);
          return { ok: false, error: "EIO" };
        })
        .then((answer) => {
          this.#running.delete(one);
          if (!one.left) one.request.respond(answer);
          this.#pump();
        });
    }
  }

  async #answer({ request, px }: Waiting): Promise<Answer> {
    const found = await request.file();
    if (!found.ok) return found;
    const { file } = found;
    if (!mayHaveThumbnail(file.type)) return { ok: true, data: null };
    const { modifiedAt, size } = file;
    const key = [file.path, modifiedAt ?? "", size ?? "", px].join("|");
    let made = this.#made.get(key);
    if (!made || ("failedAt" in made && this.#now() - made.failedAt > FAILED_MS)) {
      const make = source();
      if (typeof make === "string") return refusal(make);
      try {
        const bytes = await make(file, px);
        const fits = bytes && bytes.length <= MAX_THUMBNAIL_BYTES;
        made = { picture: fits ? bytesToBase64(bytes) : null };
      } catch (error) {
        console.warn("[net-fs/host] no thumbnail:", error);
        // It would again: that file has none.
        const overran = error instanceof DrawingOverrun;
        // (Where memory is short the file is not to blame. Whoever asked waits
        // all the same: their next one would take as much.)
        if (overran || error instanceof NoRoomToDraw) this.#rest(request.who);
        made = overran ? { picture: null } : { failedAt: this.#now() };
      }
      this.#keep(key, made);
      // It took a while: may they still read it?
      const still = await request.file();
      if (!still.ok) return still;
    } else this.#keep(key, made);
    if ("failedAt" in made) return { ok: false, error: "EIO" };
    if (made.picture === null) return { ok: true, data: null };
    return {
      ok: true,
      data: {
        type: THUMBNAIL_TYPE,
        bytes: made.picture,
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
        ...(size === undefined ? {} : { size }),
      },
    };
  }

  #keep(key: string, made: Made): void {
    this.#made.delete(key); // kept last: the least recently asked for go first
    this.#made.set(key, made);
    for (const oldest of this.#made.keys()) {
      if (this.#made.size <= KEPT) break;
      this.#made.delete(oldest);
    }
  }
}
