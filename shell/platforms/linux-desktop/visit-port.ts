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
  readVisits,
  sendVisit,
  type VisitNews,
} from "../../../sdk/platform/native/linux/visit-wire.ts";
import { parseRemoteInput } from "../../../sdk/net/remote-desktop/internal/protocol.ts";
import type { RemoteInput } from "./remote-input.ts";
import type { ScreenPixels } from "./screen-pixels.ts";
import type { VisitorGate } from "./visitor-gate.ts";

/** How long a caller has to say who it is. */
const CLAIM_MS = 5000;
const MOST_UNKNOWN = 8;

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
  readonly gate: Pick<VisitorGate, "visiting" | "onChange">;
  readonly remote: Pick<RemoteInput, "input" | "start" | "stop" | "active">;
  readonly pixels: Pick<ScreenPixels, "still">;
  /** The part of the desktop a visitor sees. */
  area(): DesktopRect;
  /** Hears each frame the desktop draws. */
  onFrame(listener: () => void): () => void;
}): Promise<VisitPort> {
  const { path, gate, remote, pixels } = options;
  const unknown = new Map<
    string,
    { readonly socket: Socket; readonly limit: ReturnType<typeof setTimeout> }
  >();
  let line: Socket | null = null;
  let unwatch: (() => void) | null = null;
  /** It was told that something changed since its last picture. */
  let told = false;
  let asked = false;
  let reading = false;

  const say = (news: VisitNews, bytes?: Uint8Array) => {
    if (line && !line.destroyed) sendVisit(line, news, bytes);
  };
  const over = () => {
    line = null;
    unwatch?.();
    unwatch = null;
    asked = false;
    remote.stop();
  };

  async function picture() {
    if (reading) return;
    // Asked for while a password is: it waits for the answer to that.
    if (gate.visiting() !== "yes") return;
    asked = false;
    reading = true;
    told = false;
    const to = line;
    const area = options.area();
    const taken = await pixels
      .still(
        // Asked again as the frame is read: the lock may be on it by then.
        { kind: "area", area: () => (gate.visiting() === "yes" ? area : null) },
        { pointer: false },
      )
      .catch((error: unknown) => {
        console.warn("[linux-desktop] no picture for a visitor:", String(error));
        return null;
      });
    reading = false;
    if (to === line) {
      if (taken)
        say(
          {
            type: "picture",
            width: taken.width,
            height: taken.height,
            logicalWidth: area.width,
            logicalHeight: area.height,
          },
          taken.data,
        );
      else if (gate.visiting() === "yes") say({ type: "no-picture" });
      else asked = true;
    }
    if (asked) void picture();
  }

  const watch = (on: boolean) => {
    unwatch?.();
    unwatch = null;
    told = false;
    if (!on) return;
    unwatch = options.onFrame(() => {
      // The frame drawn for its own picture is none.
      if (told || reading) return;
      told = true;
      say({ type: "changed" });
    });
  };

  function hear(message: unknown) {
    if (typeof message !== "object" || message === null) return;
    const order = message as { type?: unknown; on?: unknown; input?: unknown };
    switch (order.type) {
      case "watch":
        watch(order.on === true);
        return;
      case "picture":
        asked = true;
        void picture();
        return;
      case "control":
        if (order.on === true) remote.start();
        else remote.stop();
        if (order.on === true && !remote.active()) say({ type: "ended" });
        return;
      case "cancel":
        remote.input.cancel();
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
    const read = readVisits(0, (message) => {
      // Nobody is heard before it is known.
      if (line === socket) hear(message);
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
    say({ type: "visiting", visiting });
    if (visiting === "no") asked = false;
    if (asked) void picture();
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
      say({ type: "visiting", visiting: gate.visiting() });
      return true;
    },
    ended() {
      say({ type: "ended" });
    },
    dispose() {
      unfollow();
      server.close();
      for (const { socket } of unknown.values()) socket.destroy();
      const last = line;
      if (last) over();
      last?.destroy();
      rmSync(path, { force: true });
    },
  };
}
