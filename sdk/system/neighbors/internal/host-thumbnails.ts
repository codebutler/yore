// Small pictures of this computer's files for the neighbors who may read
// them (KIND_THUMBNAIL). One is made only once its turn has come and the file
// has passed the same check as a read of it, a few at a time however many
// neighbors ask, and kept for the next who does. Who draws it is the
// desktop's to say (useThumbnailMaker), as is that nobody will.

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
 *  reads and unpacks: the file may be one a neighbor left here. */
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
  readonly peer: string;
  /** What the peer sent with it. */
  readonly payload: unknown;
  /** The file, if the peer may read it at the moment this is called. */
  file(): Promise<{ ok: true; file: HostFile } | { ok: false; error: string }>;
  respond(answer: Answer): void;
}

const RUNNING = 2;
const WAITING_PER_PEER = 8;
const WAITING = 64;
const KEPT = 200;
/** A file that could not be drawn is not tried again for this long. */
const FAILED_MS = 60_000;

interface Waiting {
  readonly request: ThumbnailRequest;
  readonly px: number;
  readonly since: number;
}
type Made = { readonly picture: string | null } | { readonly failedAt: number };

export class ThumbnailHost {
  readonly #now: () => number;
  #waiting: Waiting[] = [];
  /** The peers one is being made for now; each has one at a time. */
  readonly #running = new Set<Waiting>();
  /** How many are being made, those of peers that left included. */
  #busy = 0;
  readonly #made = new Map<string, Made>();

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  ask(request: ThumbnailRequest): void {
    const { payload, peer } = request;
    const px = payload && typeof payload === "object" && "px" in payload ? payload.px : null;
    const who = source();
    if (typeof who === "string") request.respond(refusal(who));
    else if (typeof px !== "number" || !THUMBNAIL_SIZES.includes(px))
      request.respond({ ok: false, error: "ERANGE" });
    else if (
      this.#waiting.length >= WAITING ||
      this.#waiting.filter((one) => one.request.peer === peer).length >= WAITING_PER_PEER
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
    for (const one of this.#running) if (one.request.peer === peer) this.#running.delete(one);
  }

  clear(): void {
    this.#waiting = [];
    this.#made.clear();
  }

  #pump(): void {
    // Whoever asked has stopped waiting for these.
    const oldest = this.#now() - THUMBNAIL_TIMEOUT_MS;
    this.#waiting = this.#waiting.filter((one) => one.since > oldest);
    while (this.#busy < RUNNING) {
      const at = this.#waiting.findIndex(
        ({ request }) => ![...this.#running].some((one) => one.request.peer === request.peer),
      );
      const one = this.#waiting[at];
      if (!one) return;
      this.#waiting.splice(at, 1);
      this.#running.add(one);
      this.#busy++;
      void this.#answer(one)
        .catch((error: unknown): Answer => {
          console.warn("[net-fs/host] thumbnail failed:", error);
          return { ok: false, error: "EIO" };
        })
        .then((answer) => {
          this.#busy--;
          // Not to a peer that has left.
          if (this.#running.delete(one)) one.request.respond(answer);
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
        made = { failedAt: this.#now() };
      }
    }
    this.#made.delete(key); // kept last: the least recently asked for go first
    this.#made.set(key, made);
    for (const oldest of this.#made.keys()) {
      if (this.#made.size <= KEPT) break;
      this.#made.delete(oldest);
    }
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
}
