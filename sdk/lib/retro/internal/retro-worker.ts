// Module worker entrypoint for Retro: one libretro core per worker. Its
// browser surface is the platform host's; this file only wires the session
// protocol to it.
import {
  installRetroWorkerHost,
  type RetroWorkerHost,
} from "../../../platform/vendors/retro-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

import type { RetroBoot, RetroWorkerCommand, RetroWorkerEvent } from "./protocol.ts";

const post = (message: RetroWorkerEvent, options?: StructuredSerializeOptions) => {
  self.postMessage(message, options);
};

let host: RetroWorkerHost | undefined;

/** A thrown value's message: Emscripten throws objects that carry one
 *  without being Errors (ExitStatus). */
function describe(error: unknown): string {
  // Emscripten may throw non-Error primitives; retain their original diagnostic spelling.
  const fallback = () => String(error);
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message) return message;
  try {
    const json: unknown = JSON.stringify(error);
    return typeof json === "string" ? json : fallback();
  } catch {
    return fallback();
  }
}
let chunks = 0;
let debugging = false;
let stopped = false;

async function boot(message: RetroBoot): Promise<void> {
  debugging = !!message.debug;
  const log = message.debug
    ? (text: string) => {
        post({ type: "log", text });
      }
    : () => {};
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
    onStore: (key, record) => {
      post({
        type: "store",
        key,
        record: record && {
          timestamp: Number(record.timestamp),
          mode: record.mode,
          contents: record.contents ?? null,
        },
      });
    },
    onPcm: (sampleRate, channels) => {
      if (++chunks % 200 === 1)
        log(
          `pcm ${String(chunks)}: ${String(channels[0]?.length)} frames at ${String(sampleRate)}`,
        );
      post(
        { type: "pcm", sampleRate, channels },
        { transfer: channels.map((channel) => channel.buffer) },
      );
    },
    log,
  });
  if (stopped) return;
  let publish: (() => void) | null = null;
  let commits = 0;
  const canvas = await host.canvas(message.canvas, () => {
    if (stopped) return;
    if (++commits % 300 === 1) log(`commit ${String(commits)}`);
    publish?.();
    if (message.displayPaced) post({ type: "frame" });
  });
  publish = workerFramePublisher(message, "canvas", canvas);
  await host.start(message);
  post({ type: "started" });
}

self.onmessage = ({ data }: MessageEvent<RetroWorkerCommand>) => {
  switch (data.type) {
    case "boot":
      void boot(data).catch((error: unknown) => {
        post({ type: "fatal", text: describe(error) });
      });
      break;
    case "command":
      if (debugging) post({ type: "log", text: `command ${JSON.stringify(data.command)}` });
      try {
        host?.command(data.command);
      } catch (error) {
        post({ type: "warn", text: describe(error) });
      }
      break;
    case "resize":
      host?.resize(data.width, data.height);
      break;
    case "quit":
      stopped = true;
      host?.stop();
      // IDBFS persists the final battery save asynchronously: let it out before answering.
      setTimeout(() => {
        post({ type: "quit-done" });
      }, 200);
      break;
  }
};
