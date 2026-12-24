// Where `yore-netd` gets the desktop's picture and brings what a visitor does
// (visit-wire.ts). It has the network and knows who the visitor is; what of
// this desktop they get is decided here, by the gate, for each picture and
// each key.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import {
  ALIVE_MS,
  CLIPBOARD_BYTES,
  readVisits,
  sendVisit,
  SILENT_MS,
  type VisitNews,
  type VisitQuestion,
  type Visitor,
} from "../../../sdk/platform/native/linux/visit-wire.ts";
import {
  MAX_DISPLAY_WIDTH,
  MAX_PIXELS,
  parseRemoteInput,
} from "../../../sdk/net/remote-desktop/internal/protocol.ts";
import type { LinuxClipboard } from "./clipboard.ts";
import { toldSize, type RemoteInput } from "./remote-input.ts";
import type { PictureTrack, ScreenPixels } from "./screen-pixels.ts";
import type { VisitorGate } from "./visitor-gate.ts";
import { createVisitors, type Visitors } from "./visitors.ts";

/** How long a caller has to say who it is. */
const CLAIM_MS = 5000;
const MOST_UNKNOWN = 8;
/** Whoever did something here so short a time ago answers a question
 *  themselves. */
const HERE_MS = 10_000;

/** The largest picture the protocol between the computers takes. */
const LIMITS = { side: MAX_DISPLAY_WIDTH, pixels: MAX_PIXELS };

const text = (value: unknown, most: number): string =>
  typeof value === "string" ? value.slice(0, most) : "";

function readVisitors(value: unknown): readonly Visitor[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each: unknown) => {
    if (typeof each !== "object" || each === null) return [];
    const { id, name, key, control, shell } = each as Record<string, unknown>;
    // The user would know nothing of one without a key: the name is only said.
    if (!text(id, 80) || !text(key, 200)) return [];
    return [
      {
        id: text(id, 80),
        name: text(name, 200),
        key: text(key, 200),
        control: control === true && shell !== true,
        shell: shell === true,
      },
    ];
  });
}

function readQuestion(value: unknown): VisitQuestion | null {
  if (typeof value !== "object" || value === null) return null;
  const { grant, name, key } = value as Record<string, unknown>;
  if ((grant !== "view" && grant !== "control" && grant !== "shell") || !text(key, 200))
    return null;
  return { grant, name: text(name, 200), key: text(key, 200) };
}

export interface VisitPort {
  /** The caller that knows `secret` is `yore-netd`. False when nobody was told
   *  that one. */
  claim(secret: string): boolean;
  /** The visitor does not use the desktop any more: it was taken back. */
  ended(): void;
  dispose(): void;
}

export async function openVisitPort(options: {
  readonly path: string;
  readonly gate: Pick<VisitorGate, "visiting" | "onChange" | "keepPrivate" | "waitsFor" | "cancel">;
  readonly remote: Pick<RemoteInput, "input" | "start" | "stop" | "active" | "sinceHere">;
  readonly pixels: Pick<ScreenPixels, "track">;
  readonly tray: Parameters<typeof createVisitors>[0]["tray"];
  /** Lights screens that are off, for such a question. */
  light(): void;
  /** Asks the user something a visitor wants. */
  readonly ask: Parameters<typeof createVisitors>[0]["show"];
  notify(text: string): void;
  readonly clipboard: Pick<LinuxClipboard, "onText" | "bring">;
  /** The part of the desktop a visitor sees. */
  area(): DesktopRect;
}): Promise<VisitPort> {
  const { path, gate, remote, pixels } = options;
  const unknown = new Map<
    string,
    { readonly socket: Socket; readonly limit: ReturnType<typeof setTimeout> }
  >();
  let line: Socket | null = null;
  let track: PictureTrack | null = null;
  let asked = false;
  let reading = false;
  /** Who has control, and whom it was taken from here: that one has it again
   *  only once `yore-netd` gave it anew. */
  let controller = "";
  let takenFrom = "";
  /** Whose visit the lock ended, though `yore-netd` may name them still. */
  let gone: ReadonlySet<string> = new Set();
  let named: readonly string[] = [];
  let heardAt = 0;
  /** What is copied here is wanted there. */
  let copies = false;
  /** Whether the clipboard is the visitor's too: only while they use the
   *  desktop, and never while something is asked that is not theirs to see. */
  const sharesClipboard = () => remote.active() && gate.visiting() === "yes";
  let listening: ReturnType<typeof setInterval> | undefined;

  const say = (news: VisitNews, bytes?: Uint8Array) => {
    if (line && !line.destroyed) sendVisit(line, news, bytes);
  };
  const sayVisiting = () => {
    say({ type: "visiting", visiting: gate.visiting(), question: gate.waitsFor() });
  };
  /** What a visitor holds does not stay down when `yore-netd` hangs. */
  const listen = () => {
    clearInterval(listening);
    listening = undefined;
    if (!controller) return;
    let quiet = false;
    listening = setInterval(() => {
      const silent = performance.now() - heardAt > SILENT_MS;
      if (silent && !quiet) remote.input.cancel();
      quiet = silent;
    }, ALIVE_MS);
    listening.unref();
  };
  const takeBack = () => {
    takenFrom = controller;
    remote.stop();
  };
  const visitors: Visitors = createVisitors({
    gate,
    tray: options.tray,
    light() {
      options.light();
    },
    show: options.ask,
    notify(text) {
      options.notify(text);
    },
    line: {
      answer(id, answer) {
        say({ type: "answer", id, answer });
      },
      stop(visitor, what) {
        // It ends here at once, whatever the other end does.
        if (visitor.control) takeBack();
        say({ type: "stop", visitor: visitor.id, what });
      },
      cut: () => line?.destroy(),
    },
  });
  /** Nobody visits any more. */
  const end = () => {
    visitors.clear();
    track?.stop();
    track = null;
    asked = false;
    controller = "";
    takenFrom = "";
    listen();
    remote.stop();
  };
  const over = () => {
    line = null;
    gone = new Set();
    named = [];
    copies = false;
    end();
  };

  async function picture() {
    const mine = track;
    if (reading || !mine) return;
    // Asked for while a password is: it waits for the answer to that. Nor does
    // anyone see the desktop whom the tray does not name.
    if (gate.visiting() !== "yes" || !visitors.any()) return;
    asked = false;
    reading = true;
    const to = line;
    const area = options.area();
    const taken = await mine
      // Asked again as the frame is read: the lock may be on it by then.
      .next(() => (gate.visiting() === "yes" && visitors.any() ? area : null))
      .catch((error: unknown) => {
        console.warn("[linux-desktop] no picture for a visitor:", String(error));
        return null;
      });
    reading = false;
    // What a new one keeps begins with a whole picture.
    if (to === line && mine === track) {
      const told = toldSize(area);
      if (taken)
        say(
          {
            type: "picture",
            width: taken.width,
            height: taken.height,
            parts: taken.parts.map(({ x, y, width, height }) => [x, y, width, height]),
            logicalWidth: told.width,
            logicalHeight: told.height,
          },
          taken.data,
        );
      else if (gate.visiting() === "yes" && visitors.any()) say({ type: "no-picture" });
      else asked = true;
    } else if (to === line) asked = true;
    if (asked) void picture();
  }

  const watch = (on: boolean) => {
    if (on === (track !== null)) return;
    track?.stop();
    track = on
      ? pixels.track(LIMITS, () => {
          say({ type: "changed" });
        })
      : null;
  };

  function hear(message: unknown, bytes: Uint8Array) {
    if (typeof message !== "object" || message === null) return;
    heardAt = performance.now();
    const order = message as {
      type?: unknown;
      visitors?: unknown;
      copies?: unknown;
      id?: unknown;
      question?: unknown;
      input?: unknown;
    };
    // (`alive` says no more than that.)
    switch (order.type) {
      case "visitors": {
        const said = readVisitors(order.visitors);
        copies = order.copies === true;
        named = said.map(({ id }) => id);
        // Behind the lock nobody's visit begins, nor goes on after it.
        gone = new Set(named.filter((id) => gate.visiting() === "no" || gone.has(id)));
        const now = said.filter(({ id }) => !gone.has(id));
        visitors.set(now);
        watch(now.some(({ shell }) => !shell));
        if (asked) void picture();
        const next = now.find((visitor) => visitor.control)?.id ?? "";
        if (next !== takenFrom) takenFrom = "";
        if (next !== controller) remote.stop();
        if (next !== controller) {
          controller = next;
          listen();
        }
        if (!next && said.some(({ control }) => control)) say({ type: "ended", taken: false });
        if (!next || next === takenFrom || remote.active()) return;
        remote.start();
        if (remote.active()) return;
        // It begins once it is given anew, not by itself.
        takenFrom = next;
        say({ type: "ended", taken: false });
        return;
      }
      case "ask": {
        const question = readQuestion(order.question);
        if (question) visitors.ask(String(order.id), question);
        else say({ type: "answer", id: String(order.id), answer: null });
        return;
      }
      case "withdraw":
        visitors.withdraw(String(order.id));
        return;
      case "picture":
        asked = true;
        void picture();
        return;
      case "dismiss":
        say({
          type: "dismissed",
          done:
            remote.active() &&
            remote.sinceHere() > HERE_MS &&
            typeof order.question === "number" &&
            gate.cancel(order.question),
        });
        return;
      case "cancel":
        remote.input.cancel();
        return;
      case "clipboard":
        if (bytes.length && sharesClipboard())
          options.clipboard.bring(new TextDecoder().decode(bytes));
        return;
      case "input": {
        const input = parseRemoteInput(
          { ...(order.input as object | null), sid: "", frame: 1, seq: 1, lease: 1 },
          "",
        );
        if (input?.type === "pointer") remote.input.pointer(input.sample);
        else if (input?.type === "wheel") remote.input.wheel(input.sample);
        else if (input?.type === "key") remote.input.key(input.sample);
        else if (input?.type === "text") remote.input.text(input.sample.text);
        else if (input?.type === "preedit")
          remote.input.preedit(input.sample.text, input.sample.start, input.sample.length);
        else if (input) remote.input.cancelComposition();
      }
    }
  }

  const server = createServer((socket) => {
    const secret = randomBytes(32).toString("hex");
    const limit = setTimeout(() => socket.destroy(), CLAIM_MS);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(limit);
      unknown.delete(secret);
      if (line === socket) over();
    });
    const read = readVisits(CLIPBOARD_BYTES, (message, bytes) => {
      // Nobody is heard before it is known.
      if (line === socket) hear(message, bytes);
      else socket.destroy();
    });
    socket.on("data", (chunk: Buffer) => {
      try {
        read(chunk);
      } catch (error) {
        console.warn("[linux-desktop] the visit's line:", String(error));
        socket.destroy();
      }
    });
    if (unknown.size >= MOST_UNKNOWN) {
      socket.destroy();
      return;
    }
    unknown.set(secret, { socket, limit });
    sendVisit(socket, { type: "hello", secret });
  });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // One desktop has this folder; what is there is left of one that ended.
  rmSync(path, { force: true });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(path, done);
  });
  chmodSync(path, 0o600);
  server.unref();

  const unfollow = gate.onChange((visiting) => {
    if (visiting === "no") {
      gone = new Set(named);
      end();
    }
    sayVisiting();
    if (asked) void picture();
  });

  const unhear = options.clipboard.onText((text) => {
    if (!copies || !sharesClipboard()) return;
    const [to, by] = [line, controller];
    void text.then((copied) => {
      // Theirs is what was copied while they used it, not what is by then.
      if (!copied || line !== to || controller !== by || !copies || !sharesClipboard()) return;
      const bytes = new TextEncoder().encode(copied);
      if (bytes.length <= CLIPBOARD_BYTES) say({ type: "clipboard" }, bytes);
    });
  });

  return {
    claim(secret) {
      const caller = unknown.get(secret);
      if (!caller) return false;
      unknown.delete(secret);
      clearTimeout(caller.limit);
      // It was started again: what the last one had is over.
      const last = line;
      if (last) over();
      last?.destroy();
      line = caller.socket;
      say({ type: "admitted" });
      sayVisiting();
      return true;
    },
    ended() {
      takeBack();
      say({ type: "ended", taken: gate.visiting() !== "no" });
    },
    dispose() {
      unfollow();
      unhear();
      server.close();
      for (const { socket } of unknown.values()) socket.destroy();
      const last = line;
      if (last) over();
      last?.destroy();
      rmSync(path, { force: true });
    },
  };
}
