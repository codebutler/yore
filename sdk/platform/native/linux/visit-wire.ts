// The line between the desktop and `yore-netd` while someone at another
// computer sees or uses the desktop: messages in JSON, a picture's pixels
// behind the one that is about them. Keys and pictures go no other way: what
// is said on the session bus, any program may listen to.
//
// Whoever connects is nobody yet. The desktop says a secret on the line, and
// the caller repeats it on the bus (`ClaimVisit`), where the desktop can see
// which program it is; a program that only listens there learns nothing it
// could use, for the line is the other's. One of the same user that puts a
// socket of its own in the desktop's place and hands on what is said there
// gets between the two: this keeps programs apart, not one that goes to
// lengths (bus-peer.ts).

/** Someone who sees the desktop, and uses it when `control` is set; or, when
 *  `shell` is, has a shell and nothing of the desktop. */
export interface Visitor {
  readonly id: string;
  /** The name they go by, which they chose. */
  readonly name: string;
  /** The key they proved to have. */
  readonly key: string;
  readonly control: boolean;
  readonly shell?: boolean;
}

/** Asked of the user: whether someone may see the desktop, use it, or have a
 *  shell. */
export interface VisitQuestion {
  readonly grant: "view" | "control" | "shell";
  /** As a visitor's. */
  readonly name: string;
  readonly key: string;
}

/** `always` and `block` are to be remembered. */
export type VisitAnswer = "once" | "always" | "deny" | "block";

/** What the desktop hears. */
export type VisitOrder =
  /** Everyone who is here now. Nobody named here gets no picture, and only one
   *  who has control uses the desktop. */
  | {
      readonly type: "visitors";
      readonly visitors: readonly Visitor[];
      /** What is copied on the desktop is for whoever has control. */
      readonly copies: boolean;
    }
  | { readonly type: "ask"; readonly id: string; readonly question: VisitQuestion }
  | { readonly type: "withdraw"; readonly id: string }
  /** A picture of the desktop as it is now. */
  | { readonly type: "picture" }
  /** What the visitor did, as the protocol between the computers has it. */
  | { readonly type: "input"; readonly input: { readonly type: string; readonly sample: unknown } }
  /** What the visitor copied, as text in the bytes: it is on the clipboard
   *  here then. */
  | { readonly type: "clipboard" }
  /** What the visitor holds is let go. */
  | { readonly type: "cancel" }
  /** The visitor who has control wants the question taken away that the visit
   *  waits for (`visiting`); answered with "dismissed". */
  | { readonly type: "dismiss"; readonly question: number }
  /** Said while somebody has control: `yore-netd` still runs. */
  | { readonly type: "alive" };

/** How often it is said, and after how long without it what a visitor holds
 *  is let go. */
export const ALIVE_MS = 1000;
export const SILENT_MS = 5000;

/** What it answers. */
export type VisitNews =
  | { readonly type: "hello"; readonly secret: string }
  | { readonly type: "admitted" }
  /** `question`: what it waits for can be taken away by this number. */
  | {
      readonly type: "visiting";
      readonly visiting: "yes" | "waits" | "no";
      readonly question: number | null;
    }
  /** Whether the question was taken away. */
  | { readonly type: "dismissed"; readonly done: boolean }
  /** Null: nobody was asked, or nobody answered. */
  | { readonly type: "answer"; readonly id: string; readonly answer: VisitAnswer | null }
  /** The user ended a visit, or takes only the control. */
  | { readonly type: "stop"; readonly visitor: string; readonly what: "control" | "visit" }
  /** What was copied here, as text in the bytes. */
  | { readonly type: "clipboard" }
  /** Something else shows than in the last picture; said once. */
  | { readonly type: "changed" }
  /** The picture, as what changed of the one before on this line: each part's
   *  RGBA is in the bytes, one after another. One of another size, and the
   *  first after nobody was here, is a single part that is all of it. The
   *  logical size is what a place is given in. */
  | {
      readonly type: "picture";
      readonly width: number;
      readonly height: number;
      readonly logicalWidth: number;
      readonly logicalHeight: number;
      /** Each its left, top, width and height. */
      readonly parts: readonly (readonly [number, number, number, number])[];
    }
  /** The screens are off. */
  | { readonly type: "no-picture" }
  /** The visitor does not use the desktop any more; `taken`: whoever is at it
   *  took it back. */
  | { readonly type: "ended"; readonly taken: boolean };

/** The most text of a clipboard that goes over it, as between the computers. */
export const CLIPBOARD_BYTES = 64 * 1024;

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
