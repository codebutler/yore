// The desktop as `yore-netd` has it for a visitor: its picture and its input,
// over the line of visit-wire.ts, in the shape the service that serves
// visitors asks for on every platform.
import { createConnection } from "node:net";
import type {
  DesktopCaptureFrame,
  DesktopCaptureSource,
} from "../../../sdk/platform/desktop-capture.ts";
import type { DesktopRemoteInput } from "../../../sdk/platform/desktop-remote-input.ts";
import {
  ALIVE_MS,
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
   *  picture, and only one with control uses the desktop. */
  visitors(visitors: readonly Visitor[]): void;
  /** Asks the user; null when nobody was asked or nobody answered. */
  ask(question: VisitQuestion, signal?: AbortSignal): Promise<VisitAnswer | null>;
  /** What a visit waits for: the desktop asks its user something that is not
   *  the visitor's to see. */
  waits(): Waits | null;
  /** Has it taken away unanswered, for whoever has control; whether it was. */
  dismiss(question: number): Promise<boolean>;
  close(): void;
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
  const waiting: ((frame: DesktopCaptureFrame | null) => void)[] = [];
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
  const answer = (frame: DesktopCaptureFrame | null) => {
    for (const each of waiting.splice(0)) each(frame);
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
          if (waiting.push(resolve) === 1) order({ type: "picture" });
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
    visitors(visitors) {
      order({ type: "visitors", visitors });
      clearInterval(alive);
      alive = undefined;
      if (visitors.some(({ control }) => control))
        alive = setInterval(() => {
          order({ type: "alive" });
        }, ALIVE_MS);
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
        case "picture": {
          const { width, height, logicalWidth, logicalHeight } = news;
          const data = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.length);
          const pixels = { width, height, data };
          answer({
            width,
            height,
            logicalWidth,
            logicalHeight,
            pixels,
            encodePng: () => options.encodePng(pixels),
          });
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
