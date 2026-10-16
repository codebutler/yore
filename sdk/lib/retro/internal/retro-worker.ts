// Module worker entrypoint for Retro: one libretro core per worker. Its
// browser surface is the platform host's; this file only wires the session
// protocol to it.
import {
  installRetroWorkerHost,
  type RetroCommand,
  type RetroGame,
  type RetroWorkerHost,
} from "../../../platform/vendors/retro-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

interface StoredRecord {
  readonly timestamp: number;
  readonly mode: number;
  readonly contents: Uint8Array | null;
}

interface Boot extends RetroGame {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly displayPaced?: boolean;
  readonly scale?: number;
  readonly records: readonly [string, StoredRecord][];
  readonly debug?: boolean;
}

let host: RetroWorkerHost | undefined;

/** A thrown value's message: Emscripten throws objects that carry one
 *  without being Errors (ExitStatus). */
function describe(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message) return message;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
let chunks = 0;
let debugging = false;
let stopped = false;

async function boot(message: Boot): Promise<void> {
  debugging = !!message.debug;
  const log = message.debug ? (text: string) => self.postMessage({ type: "log", text }) : () => {};
  host = await installRetroWorkerHost({
    root: message.base,
    scale: message.scale,
    records: new Map(
      message.records.map(([key, record]) => [
        key,
        {
          // IDBFS compares timestamps as Dates.
          timestamp: new Date(record.timestamp),
          mode: record.mode,
          ...(record.contents ? { contents: record.contents } : {}),
        },
      ]),
    ),
    onStore: (key, record) =>
      self.postMessage({
        type: "store",
        key,
        record: record && {
          timestamp: Number(record.timestamp),
          mode: record.mode,
          contents: record.contents ?? null,
        },
      }),
    onPcm: (sampleRate, channels) => {
      if (++chunks % 200 === 1)
        log(`pcm ${chunks}: ${channels[0]?.length} frames at ${sampleRate}`);
      self.postMessage(
        { type: "pcm", sampleRate, channels },
        { transfer: channels.map((channel) => channel.buffer as ArrayBuffer) },
      );
    },
    log,
  });
  if (stopped) return;
  let publish: (() => void) | null = null;
  let commits = 0;
  const canvas = await host.canvas(message.canvas, () => {
    if (stopped) return;
    if (++commits % 300 === 1) log(`commit ${commits}`);
    publish?.();
    if (message.displayPaced) self.postMessage({ type: "frame" });
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  await host.start(message);
  self.postMessage({ type: "started" });
}

self.onmessage = ({ data }) => {
  if (data.type === "boot")
    void boot(data).catch((error: unknown) =>
      self.postMessage({
        type: "fatal",
        text: describe(error),
      }),
    );
  else if (data.type === "command") {
    if (debugging)
      self.postMessage({ type: "log", text: `command ${JSON.stringify(data.command)}` });
    try {
      host?.command(data.command as RetroCommand);
    } catch (error) {
      self.postMessage({
        type: "warn",
        text: describe(error),
      });
    }
  } else if (data.type === "resize") host?.resize(data.width, data.height);
  else if (data.type === "quit") {
    stopped = true;
    host?.stop();
    // The final battery save reaches the store asynchronously (IDBFS's own
    // persist): let it out before answering.
    setTimeout(() => self.postMessage({ type: "quit-done" }), 200);
  }
};
