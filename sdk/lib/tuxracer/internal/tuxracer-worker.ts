// Module worker entrypoint for Tux Racer: the vendored game is an ES module.
// Its browser surface is the platform host's; this file only wires the
// session protocol to it.
import {
  installTuxracerWorkerHost,
  type TuxracerWorkerHost,
} from "../../../platform/vendors/tuxracer-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";

import type { TuxracerBoot, TuxracerRequest, TuxracerReply } from "./protocol.ts";

function send(message: TuxracerReply): void {
  self.postMessage(message);
}

let host: TuxracerWorkerHost | undefined;
let stopped = false;

async function boot(message: TuxracerBoot): Promise<void> {
  const log = message.debug
    ? (text: string) => {
        send({ type: "log", text });
      }
    : () => {};
  host = await installTuxracerWorkerHost({
    log,
    root: message.base,
    scale: message.scale,
    width: message.width,
    height: message.height,
    onAudio: (request) => {
      send({ type: "audio", request });
    },
    onFatal: (text) => {
      send({ type: "fatal", text });
    },
  });
  if (stopped) return;
  let publishGame: (() => void) | null = null;
  let publishHud: (() => void) | null = null;
  let painted = false;
  let commits = 0;
  let hudFrames = 0;
  const game = await host.gameCanvas(message.canvas, () => {
    if (stopped) return;
    if (++commits % 120 === 1) log(`game commit ${String(commits)}`);
    publishGame?.();
    if (message.displayPaced) send({ type: "frame", layer: "game" });
    if (!painted) {
      painted = true;
      send({ type: "painted" });
    }
  });
  publishGame = workerFramePublisher(message, "canvas", game);
  const hud = host.hudCanvas(message.hud, () => {
    if (stopped) return;
    if (++hudFrames % 30 === 1) log(`hud frame ${String(hudFrames)}`);
    publishHud?.();
    if (message.displayPaced) send({ type: "frame", layer: "hud" });
  });
  publishHud = workerFramePublisher(message, "hud", hud);
  log(`canvases bound (game ${publishGame ? "published" : "direct"})`);
  await host.start();
  log("game started");
  send({ type: "ready" });
}

self.onmessage = ({ data }: MessageEvent<TuxracerRequest>) => {
  if (data.type === "boot")
    void boot(data).catch((error: unknown) => {
      send({
        type: "fatal",
        text: error instanceof Error ? error.message : String(error),
      });
    });
  else if (data.type === "input") host?.dispatchInput(data);
  else if (data.type === "resize") host?.resize(data.width, data.height);
  else if (data.type === "audio") host?.audio(data.reply);
  else {
    stopped = true;
    host?.stop();
    send({ type: "quit-done" });
  }
};
