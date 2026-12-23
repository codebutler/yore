// The line between the desktop and `yore-netd` while someone at another
// computer sees or uses the desktop: messages in JSON, a picture's pixels
// behind the one that is about them. Keys and pictures go no other way: what
// is said on the session bus, any program may listen to.
//
// Whoever connects is nobody yet. The desktop says a secret on the line, and
// the caller repeats it on the bus (`ClaimVisit`), where the desktop can see
// which program it is; a program that only listens there learns nothing it
// could use, for the line is the other's.

/** What the desktop hears. */
export type VisitOrder =
  /** Someone looks, or nobody any more: it says when the desktop changed. */
  | { readonly type: "watch"; readonly on: boolean }
  /** A picture of the desktop as it is now. */
  | { readonly type: "picture" }
  /** The visitor uses the desktop from now on, or no more. */
  | { readonly type: "control"; readonly on: boolean }
  /** What the visitor did, as the protocol between the computers has it. */
  | { readonly type: "input"; readonly input: { readonly type: string; readonly sample: unknown } }
  /** What the visitor holds is let go. */
  | { readonly type: "cancel" };

/** What it answers. */
export type VisitNews =
  | { readonly type: "hello"; readonly secret: string }
  | { readonly type: "admitted" }
  | { readonly type: "visiting"; readonly visiting: "yes" | "waits" | "no" }
  /** Something else shows than in the last picture; said once. */
  | { readonly type: "changed" }
  /** RGBA in the bytes; the logical size is what a place is given in. */
  | {
      readonly type: "picture";
      readonly width: number;
      readonly height: number;
      readonly logicalWidth: number;
      readonly logicalHeight: number;
    }
  /** The screens are off. */
  | { readonly type: "no-picture" }
  /** The desktop was taken back by whoever is at it. */
  | { readonly type: "ended" };

const HEAD = 8;
const LONGEST_MESSAGE = 64 * 1024;

/** Where the desktop listens. */
export const visitSocket = (runtime: string): string => `${runtime}/yore/visit.sock`;

/** Sends `message`, and `bytes` behind it. */
export function sendVisit(
  socket: { write(bytes: Uint8Array): unknown },
  message: VisitOrder | VisitNews,
  bytes?: Uint8Array,
): void {
  const text = new TextEncoder().encode(JSON.stringify(message));
  const head = new Uint8Array(HEAD + text.length);
  const sizes = new DataView(head.buffer);
  sizes.setUint32(0, text.length);
  sizes.setUint32(4, bytes?.length ?? 0);
  head.set(text, HEAD);
  socket.write(head);
  if (bytes?.length) socket.write(bytes);
}

/** Reads what comes in, in whatever pieces. Throws at what is no message:
 *  the line is of no use then. */
export function readVisits(
  most: number,
  heard: (message: unknown, bytes: Uint8Array) => void,
): (chunk: Uint8Array) => void {
  let into = new Uint8Array(HEAD);
  let at = 0;
  let part: "head" | "text" | "bytes" = "head";
  let extra = 0;
  let message: unknown;
  const next = (then: typeof part, size: number) => {
    part = then;
    into = new Uint8Array(size);
    at = 0;
  };
  const whole = () => {
    if (part === "head") {
      const sizes = new DataView(into.buffer);
      const text = sizes.getUint32(0);
      extra = sizes.getUint32(4);
      if (!text || text > LONGEST_MESSAGE || extra > most)
        throw new Error("A message on the visit's line is too long");
      next("text", text);
      return;
    }
    if (part === "text") {
      message = JSON.parse(new TextDecoder().decode(into)) as unknown;
      next("bytes", extra);
      if (extra) return;
    }
    const bytes = into;
    next("head", HEAD);
    heard(message, bytes);
  };
  return (chunk) => {
    let from = 0;
    while (from < chunk.length) {
      const some = Math.min(chunk.length - from, into.length - at);
      into.set(chunk.subarray(from, from + some), at);
      at += some;
      from += some;
      if (at === into.length) whole();
    }
  };
}
