// Module worker entrypoint for Tux Racer: the vendored game is an ES module.
// Its browser surface is the platform host's; this file only wires the
// session protocol to it.
import {
  installTuxracerWorkerHost,
  type TuxracerWorkerHost,
} from "../../../platform/vendors/tuxracer-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

interface Boot {
  readonly type: "boot";
  readonly base: string;
  readonly canvas: unknown;
  readonly hud: unknown;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly displayPaced?: boolean;
}

let host: TuxracerWorkerHost | undefined;
let stopped = false;

async function boot(message: Boot): Promise<void> {
  host = await installTuxracerWorkerHost({
    root: message.base,
    scale: message.scale,
    width: message.width,
    height: message.height,
    onAudio: (request) => self.postMessage({ type: "audio", request }),
  });
  if (stopped) return;
  let publishGame: (() => void) | null = null;
  let publishHud: (() => void) | null = null;
  let painted = false;
  const game = await host.gameCanvas(message.canvas, () => {
    if (stopped) return;
    publishGame?.();
    if (message.displayPaced) self.postMessage({ type: "frame", layer: "game" });
    if (!painted) {
      painted = true;
      self.postMessage({ type: "painted" });
    }
  });
  publishGame = workerFramePublisher(message, "canvas", game);
  const hud = host.hudCanvas(message.hud, () => {
    if (stopped) return;
    publishHud?.();
    if (message.displayPaced) self.postMessage({ type: "frame", layer: "hud" });
  });
  publishHud = workerFramePublisher(message, "hud", hud);
  await host.start();
  self.postMessage({ type: "ready" });
}

self.onmessage = ({ data }) => {
  if (data.type === "boot")
    void boot(data).catch((error: unknown) =>
      self.postMessage({
        type: "fatal",
        text: error instanceof Error ? error.message : String(error),
      }),
    );
  else if (data.type === "input") host?.dispatchInput(data);
  else if (data.type === "resize") host?.resize(data.width, data.height);
  else if (data.type === "audio") host?.audio(data.reply);
  else if (data.type === "quit") {
    stopped = true;
    host?.stop();
    self.postMessage({ type: "quit-done" });
  }
};
