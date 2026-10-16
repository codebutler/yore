// Module worker entrypoint for Flash: one Ruffle player per worker. Its
// browser surface is the platform host's; this file only wires the session
// protocol to it.
import {
  installRuffleWorkerHost,
  type RuffleWorkerHost,
} from "../../../platform/vendors/ruffle-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

interface Boot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  readonly displayPaced?: boolean;
  readonly storage: readonly [string, string][];
  readonly swf: Uint8Array;
  readonly name: string;
  readonly debug?: boolean;
}

let host: RuffleWorkerHost | undefined;
let stopped = false;
let chunks = 0;
let peak = 0;

async function boot(message: Boot): Promise<void> {
  const log = message.debug ? (text: string) => self.postMessage({ type: "log", text }) : () => {};
  host = await installRuffleWorkerHost({
    root: message.base,
    scale: message.scale,
    width: message.width,
    height: message.height,
    storage: new Map(message.storage),
    onEvent: (event) => self.postMessage({ type: "event", event }),
    onPcm: (sampleRate, channels) => {
      for (const sample of channels[0] ?? []) peak = Math.max(peak, Math.abs(sample));
      if (++chunks % 200 === 1) {
        log(
          `pcm ${chunks}: ${channels[0]?.length} frames at ${sampleRate}, peak ${peak.toFixed(3)}`,
        );
        peak = 0;
      }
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
  await host.load(message.swf, message.name);
}

self.onmessage = ({ data }) => {
  if (data.type === "boot")
    void boot(data).catch((error: unknown) =>
      self.postMessage({
        type: "fatal",
        text: error instanceof Error ? error.message : String(error),
      }),
    );
  else if (data.type === "load")
    void host
      ?.load(data.swf, data.name)
      .catch((error: unknown) => self.postMessage({ type: "fatal", text: String(error) }));
  else if (data.type === "play") host?.play();
  else if (data.type === "pause") host?.pause();
  else if (data.type === "input") host?.dispatchInput(data);
  else if (data.type === "resize") host?.resize(data.width, data.height);
  else if (data.type === "quit") {
    stopped = true;
    host?.stop();
    self.postMessage({ type: "quit-done" });
  }
};
