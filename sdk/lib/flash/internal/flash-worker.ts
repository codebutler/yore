import type { Boot, FlashCommand, FlashEvent } from "./protocol.ts";
// Module worker entrypoint for Flash: one Ruffle player per worker. Its
// browser surface is the platform host's; this file only wires the session
// protocol to it.
import {
  installRuffleWorkerHost,
  type RuffleWorkerHost,
} from "../../../platform/vendors/ruffle-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

function post(message: FlashEvent, options?: StructuredSerializeOptions): void {
  self.postMessage(message, options);
}

let host: RuffleWorkerHost | undefined;
let stopped = false;
let chunks = 0;
let peak = 0;

async function boot(message: Boot): Promise<void> {
  const log = message.debug
    ? (text: string) => {
        post({ type: "log", text });
      }
    : () => {};
  host = await installRuffleWorkerHost({
    root: message.base,
    scale: message.scale,
    width: message.width,
    height: message.height,
    storage: new Map(message.storage),
    onEvent: (event) => {
      post({ type: "event", event });
    },
    onPcm: (sampleRate, channels) => {
      for (const sample of channels[0] ?? []) peak = Math.max(peak, Math.abs(sample));
      if (++chunks % 200 === 1) {
        log(
          `pcm ${String(chunks)}: ${String(channels[0]?.length)} frames at ${String(sampleRate)}, peak ${peak.toFixed(3)}`,
        );
        peak = 0;
      }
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
  await host.load(message.swf, message.name);
}

self.onmessage = ({ data }: MessageEvent<FlashCommand>) => {
  switch (data.type) {
    case "boot":
      void boot(data).catch((error: unknown) => {
        post({ type: "fatal", text: error instanceof Error ? error.message : String(error) });
      });
      break;
    case "load":
      void host?.load(data.swf, data.name).catch((error: unknown) => {
        post({ type: "fatal", text: String(error) });
      });
      break;
    case "play":
      host?.play();
      break;
    case "pause":
      host?.pause();
      break;
    case "input":
      host?.dispatchInput(data);
      break;
    case "resize":
      host?.resize(data.width, data.height);
      break;
    case "quit":
      stopped = true;
      host?.stop();
      post({ type: "quit-done" });
      break;
  }
};
