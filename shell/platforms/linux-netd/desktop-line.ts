// The desktop as `yore-netd` has it for a visitor: its picture and its input,
// over the line of visit-wire.ts, in the shape the service that serves
// visitors asks for on every platform.
import { createConnection } from "node:net";
import type {
  DesktopCaptureFrame,
  DesktopCapturePart,
  DesktopCaptureSource,
} from "../../../sdk/platform/desktop-capture.ts";
import type { DesktopRemoteInput } from "../../../sdk/platform/desktop-remote-input.ts";
import {
  ALIVE_MS,
  CLIPBOARD_BYTES,
  readVisits,
  sendVisit,
  type VisitNews,
  type VisitAnswer,
  type VisitOrder,
  type VisitQuestion,
  type Visitor,
} from "../../../sdk/platform/native/linux/visit-wire.ts";

/** A picture of a very large desktop. */
const MOST_BYTES = 256 * 1024 * 1024;

export interface Waits {
  /** The number to have it taken away by; null when only the user may. */
  readonly question: number | null;
}

export interface DesktopLine {
  readonly capture: DesktopCaptureSource;
  readonly input: DesktopRemoteInput;
  /** Everyone who is here now, for the user to see: nobody else gets a
   *  picture, and only one with control uses the desktop. `copies`: that one
   *  gets what is copied there. */
  visitors(visitors: readonly Visitor[], copies?: boolean): void;
  /** What whoever has control copied: it is on the desktop's clipboard then. */
  bring(text: string): void;
  /** Asks the user; null when nobody was asked or nobody answered. */
  ask(question: VisitQuestion, signal?: AbortSignal): Promise<VisitAnswer | null>;
  /** What a visit waits for: the desktop asks its user something that is not
   *  the visitor's to see. */
  waits(): Waits | null;
  /** Has it taken away unanswered, for whoever has control; whether it was. */
  dismiss(question: number): Promise<boolean>;
  close(): void;
}

/** How many pictures back it is known what changed. */
const REMEMBERED = 32;

/** The desktop's picture, put together from what changed of it. */
export function createHeldPicture() {
  let width = 0;
  let height = 0;
  let data = new Uint8ClampedArray();
  let revision = 0;
  /** What each of the last pictures changed; null for all of it. */
  const changes = new Map<number, readonly DesktopCapturePart[] | null>();

  /** The picture as it now is, however it goes on. */
  const taken = () => {
    const now = { width, height, data };
    const number = revision;
    return {
      pixels: now,
      revision: number,
      changedSince: (last: number) => {
        const parts: DesktopCapturePart[] = [];
        for (let each = last + 1; each <= number; each++) {
          const change = changes.get(each);
          if (!change) return null;
          parts.push(...change);
        }
        return parts;
      },
    };
  };
  return {
    /** Takes what came, and answers with the picture it makes. Throws at what
     *  does not fit. */
    take(
      news: Pick<VisitNews & { type: "picture" }, "width" | "height" | "parts">,
      bytes: Uint8Array,
    ) {
      const parts = news.parts.map(([x, y, w, h]) => ({ x, y, width: w, height: h }));
      const size = parts.reduce((sum, part) => sum + part.width * part.height * 4, 0);
      if (
        size !== bytes.length ||
        parts.some(
          ({ x, y, width: w, height: h }) =>
            x < 0 || y < 0 || w < 1 || h < 1 || x + w > news.width || y + h > news.height,
        )
      )
        throw new Error("The parts of a picture do not fit it");
      const whole = news.width !== width || news.height !== height;
      if (whole && size !== news.width * news.height * 4)
        throw new Error("A picture of another size does not come whole");
      ({ width, height } = news);
      // The last one is still read by whoever has it.
      data = whole ? new Uint8ClampedArray(size) : data.slice();
      let at = 0;
      for (const part of parts)
        for (let row = part.y; row < part.y + part.height; row++) {
          const end = at + part.width * 4;
          data.set(bytes.subarray(at, end), (row * width + part.x) * 4);
          at = end;
        }
      changes.set(++revision, whole ? null : parts);
      changes.delete(revision - REMEMBERED);
      return taken();
    },
  };
}

/** Resolves once the desktop knows who this is. */
export function openDesktopLine(options: {
  readonly path: string;
  /** Says the secret on the bus; whether the desktop took it. */
  claim(secret: string): Promise<boolean>;
  encodePng(pixels: {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  }): Promise<Uint8Array>;
  /** What the visits wait for is another. */
  waiting?(waits: Waits | null): void;
  /** Text was copied on the desktop, while somebody has control. */
  copied?(text: string): void;
  /** The user ended a visit, or takes only the control. */
  stop(visitor: string, what: "control" | "visit"): void;
  /** The visitor does not use the desktop any more; `taken`: whoever is at it
   *  took it back. */
  ended(taken: boolean): void;
  /** The desktop is gone. */
  closed(): void;
}): Promise<DesktopLine> {
  const socket = createConnection(options.path);
  const listeners = new Set<() => void>();
  const held = createHeldPicture();
  type Wanted = (frame: DesktopCaptureFrame | null) => void;
  const waiting: Wanted[] = [];
  /** Who sees the desktop, by id; and those who want a picture since another
   *  came: the one under way was taken before the desktop knew of them, when it
   *  may have shown what is not theirs to see. */
  let viewers: ReadonlySet<string> = new Set();
  let another = false;
  const next: Wanted[] = [];
  const questions = new Map<string, (answer: VisitAnswer | null) => void>();
  let lastQuestion = 0;
  let visiting: "yes" | "waits" | "no" = "no";
  let waits: Waits | null = null;
  const dismissals: ((done: boolean) => void)[] = [];
  let alive: ReturnType<typeof setInterval> | undefined;
  let open = false;

  const order = (message: VisitOrder) => {
    if (open) sendVisit(socket, message);
  };
  const answer = (frame: (() => DesktopCaptureFrame) | null) => {
    for (const each of waiting.splice(0)) each(frame?.() ?? null);
    another = false;
    if (!next.length) return;
    waiting.push(...next.splice(0));
    if (open && visiting !== "no") order({ type: "picture" });
    else answer(null);
  };
  const changed = () => {
    for (const listener of Array.from(listeners)) listener();
  };
  const input = (type: string, sample: unknown) => {
    order({ type: "input", input: { type, sample } });
  };

  const line: DesktopLine = {
    capture: {
      backend: "native-skia",
      // A question only holds the picture back; the visit goes on after it.
      available: () => open && visiting !== "no",
      snapshot: () =>
        new Promise((resolve) => {
          if (!open || visiting === "no") {
            resolve(null);
            return;
          }
          // Several who look get the same picture.
          if (another) next.push(resolve);
          else if (waiting.push(resolve) === 1) order({ type: "picture" });
        }),
      onChanged(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    input: {
      pointer(sample) {
        input("pointer", sample);
        return open;
      },
      wheel(sample) {
        input("wheel", sample);
        return open;
      },
      key(sample) {
        input("key", sample);
      },
      text(text) {
        input("text", { text });
      },
      preedit(text, start, length) {
        input("preedit", { text, start, length });
      },
      cancelComposition() {
        input("cancel-composition", {});
      },
      cancel() {
        order({ type: "cancel" });
      },
    },
    visitors(visitors, copies = false) {
      order({ type: "visitors", visitors, copies });
      const now = new Set(visitors.filter(({ shell }) => !shell).map(({ id }) => id));
      if (waiting.length && [...now].some((id) => !viewers.has(id))) another = true;
      viewers = now;
      clearInterval(alive);
      alive = undefined;
      if (visitors.some(({ control }) => control))
        alive = setInterval(() => {
          order({ type: "alive" });
        }, ALIVE_MS);
    },
    bring(text) {
      const bytes = new TextEncoder().encode(text);
      if (open && bytes.length <= CLIPBOARD_BYTES) sendVisit(socket, { type: "clipboard" }, bytes);
    },
    ask(question, signal) {
      if (!open || signal?.aborted) return Promise.resolve(null);
      const id = String(++lastQuestion);
      return new Promise((resolve) => {
        const withdraw = () => {
          order({ type: "withdraw", id });
          done(null);
        };
        const done = (answer: VisitAnswer | null) => {
          questions.delete(id);
          signal?.removeEventListener("abort", withdraw);
          resolve(answer);
        };
        questions.set(id, done);
        signal?.addEventListener("abort", withdraw, { once: true });
        order({ type: "ask", id, question });
      });
    },
    waits: () => waits,
    dismiss(question) {
      if (!open) return Promise.resolve(false);
      return new Promise((resolve) => {
        dismissals.push(resolve);
        order({ type: "dismiss", question });
      });
    },
    close() {
      socket.destroy();
    },
  };

  return new Promise((resolve, reject) => {
    const refuse = (why: string) => {
      reject(new Error(why));
      socket.destroy();
    };
    const hear = (news: VisitNews, bytes: Uint8Array) => {
      switch (news.type) {
        case "hello":
          options.claim(news.secret).then(
            (taken) => {
              if (!taken) refuse("The desktop does not take this program for YoreNet's");
            },
            (error: unknown) => {
              refuse(String(error));
            },
          );
          return;
        case "admitted":
          open = true;
          return;
        case "visiting":
          visiting = news.visiting;
          waits = visiting === "waits" ? { question: news.question } : null;
          if (visiting === "no") answer(null);
          resolve(line);
          options.waiting?.(waits);
          changed();
          return;
        case "dismissed":
          dismissals.shift()?.(news.done);
          return;
        case "changed":
          changed();
          return;
        case "clipboard":
          options.copied?.(new TextDecoder().decode(bytes));
          return;
        case "picture": {
          const { width, height, logicalWidth, logicalHeight } = news;
          const { pixels, revision, changedSince } = held.take(news, bytes);
          answer(() => ({
            width,
            height,
            logicalWidth,
            logicalHeight,
            // Each has pixels of its own: they are given away to a worker.
            pixels: { ...pixels, data: pixels.data.slice() },
            revision,
            changedSince,
            encodePng: () => options.encodePng(pixels),
          }));
          return;
        }
        case "no-picture":
          answer(null);
          return;
        case "answer":
          questions.get(news.id)?.(news.answer);
          return;
        case "stop":
          options.stop(news.visitor, news.what);
          return;
        case "ended":
          options.ended(news.taken);
      }
    };
    const read = readVisits(MOST_BYTES, (message, bytes) => {
      hear(message as VisitNews, bytes);
    });
    socket.on("data", (chunk: Buffer) => {
      try {
        read(chunk);
      } catch (error) {
        refuse(`The desktop's line: ${String(error)}`);
      }
    });
    socket.on("error", (error) => {
      refuse(String(error));
    });
    socket.on("close", () => {
      const was = open;
      open = false;
      visiting = "no";
      waits = null;
      clearInterval(alive);
      answer(null);
      for (const done of dismissals.splice(0)) done(false);
      for (const done of Array.from(questions.values())) done(null);
      changed();
      refuse("The desktop closed the line");
      if (was) options.closed();
    });
  });
}
