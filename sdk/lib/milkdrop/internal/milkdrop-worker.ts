// Module worker entry for a MilkDrop session (sdk/lib/milkdrop.ts): fetches
// and decodes the preset pack, starts projectM on the transferred surface
// through the platform host, and speaks the session protocol
// (../protocol.ts). Display-paced, it draws once per `frame` message; on its
// own clock otherwise (.claude/rules/workers.md).
import {
  installProjectMWorkerHost,
  type ProjectMWorkerHost,
} from "../../../platform/vendors/projectm-worker-host.ts";
import { workerFramePublisher } from "../../worker-frame-publisher.ts";
import { decodePresetPack, type PresetPack } from "../preset-pack.ts";
import type { MilkdropBootMessage, MilkdropInMessage, MilkdropOutMessage } from "../protocol.ts";
import type { WorkerSurfaceValue } from "../../../platform/renderer/worker-surface-contract.ts";
import { gunzip } from "./gunzip.ts";
import { createFrameLoop } from "./frame-loop.ts";
import { readBody, type BodyProgress } from "./read-body.ts";

/** The boot message as it arrives: the canvas bridge attached the surface. */
type BootWithSurface = MilkdropBootMessage & { readonly canvas: WorkerSurfaceValue };

const post = (message: MilkdropOutMessage) => {
  self.postMessage(message);
};

let host: ProjectMWorkerHost | undefined;
let pack: PresetPack | undefined;
let displayPaced = true;
let size = { width: 1, height: 1 };
let stopped = false;
const isStopped = (): boolean => stopped;
// Nobody can see the canvas: a self-paced clock stops (the session sends no
// audio either). Display-paced, it changes nothing: the page's frame
// messages stop by themselves, and one that comes is drawn.
let suspended = false;
let log: (text: string) => void = () => {};

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A fault after `ready`: the engine cannot go on. */
function fatal(error: unknown): void {
  if (stopped) return;
  stopped = true;
  host?.dispose();
  post({ type: "fatal", text: describe(error) });
}

/** How often the pack's download reports its progress at most. */
const PROGRESS_EVERY_MS = 100;
let lastProgress: BodyProgress = { loaded: 0, total: null };

function postProgress(progress: BodyProgress): void {
  lastProgress = progress;
  post({ type: "progress", loaded: progress.loaded, total: progress.total });
}

async function loadPack(url: string, log: (text: string) => void): Promise<PresetPack> {
  const started = performance.now();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`MilkDrop's presets did not load (${String(response.status)})`);
  // Streamed, so the page sees it move (and can tell a stall from a slow link).
  let posted = -Infinity;
  const gz = await readBody(response, (progress) => {
    const now = performance.now();
    if (now - posted < PROGRESS_EVERY_MS && progress.loaded !== progress.total) return;
    posted = now;
    postProgress(progress);
  });
  postProgress({ loaded: gz.byteLength, total: lastProgress.total });
  const fetched = performance.now();
  const raw = await gunzip(gz);
  const unpacked = performance.now();
  const decoded = decodePresetPack(raw);
  log(
    `pack: fetch ${String(Math.round(fetched - started))} ms (${String(gz.byteLength)} bytes), ` +
      `gunzip ${String(Math.round(unpacked - fetched))} ms (${String(raw.length)} bytes), ` +
      `index ${String(Math.round(performance.now() - unpacked))} ms, ` +
      `${String(decoded.presets.length)} presets, ${String(decoded.textures.length)} textures`,
  );
  return decoded;
}

async function boot(message: BootWithSurface): Promise<void> {
  if (message.debug)
    log = (text: string) => {
      post({ type: "log", text });
    };
  displayPaced = message.displayPaced;
  size = { width: message.width, height: message.height };
  // A Skia page shows the canvas through a frame port; DOM and native draw it
  // directly (null).
  const publish = workerFramePublisher(message, "canvas", message.canvas);
  const started = performance.now();
  const packing = loadPack(message.packUrl, log);
  // The engine may fail first; that error is the one reported.
  packing.catch(() => {});
  const installed = await installProjectMWorkerHost(message.canvas, {
    moduleUrl: message.moduleUrl,
    width: size.width,
    height: size.height,
    log,
    onFrame() {
      publish?.();
      if (displayPaced) post({ type: "frame" });
    },
    onPresetLoaded: (index) => {
      post({ type: "preset-loaded", index });
    },
    onPresetFailed: (index, reason) => {
      post({ type: "preset-failed", index, reason });
    },
    onFatal: fatal,
  });
  if (isStopped()) {
    installed.dispose();
    return;
  }
  host = installed;
  log(`engine ready in ${String(Math.round(performance.now() - started))} ms`);
  // The engine is a step of its own: it keeps the page's stall timer alive.
  postProgress(lastProgress);
  if (size.width !== message.width || size.height !== message.height)
    host.resize(size.width, size.height);
  pack = await packing;
  if (isStopped()) return;
  host.setTextures(pack.textures);
  log(`ready in ${String(Math.round(performance.now() - started))} ms`);
  post({ type: "ready", presets: pack.presets });
  // The first frame: its commit starts the display's frame callbacks, so it
  // is drawn even while suspended (display-paced, no commit means no
  // callback, ever).
  if (displayPaced) host.render();
  else selfPaced.run(!suspended);
}

/** Not display-paced: the platform presents the canvas, so keep a clock. */
const selfPaced = createFrameLoop(
  typeof self.requestAnimationFrame === "function"
    ? (fn) => void self.requestAnimationFrame(fn)
    : (fn) => void setTimeout(fn, 16),
  () => {
    if (stopped || !host) return false;
    try {
      host.render();
    } catch (error) {
      fatal(error);
      return false;
    }
    return true;
  },
);

function suspend(on: boolean): void {
  if (on === suspended) return;
  suspended = on;
  log(
    on
      ? displayPaced
        ? "suspended (display-paced: draws only when presented)"
        : "suspended: not drawing"
      : "resumed",
  );
  // Display-paced, the page's frame messages stop and start on their own.
  if (!displayPaced && host && pack) selfPaced.run(!on);
}

function load(index: number, smooth: boolean): void {
  if (!host || !pack) return;
  if (!Number.isInteger(index) || index < 0 || index >= pack.presets.length) {
    post({ type: "preset-failed", index, reason: "there is no such preset" });
    return;
  }
  let text: string;
  try {
    text = pack.presetText(index);
  } catch (error) {
    post({ type: "preset-failed", index, reason: describe(error) });
    return;
  }
  host.load(index, text, smooth);
}

self.onmessage = ({ data }: MessageEvent<MilkdropInMessage>) => {
  if (data.type === "quit") {
    stopped = true;
    host?.dispose();
    host = undefined;
    post({ type: "quit-done" });
    return;
  }
  if (stopped) return;
  if (data.type === "boot") {
    void boot(data as BootWithSurface).catch((error: unknown) => {
      if (stopped) return;
      stopped = true;
      host?.dispose();
      post({ type: "fatal", text: describe(error) });
    });
    return;
  }
  try {
    if (data.type === "frame") {
      // Display-paced, a frame is the cue to draw whether or not the page
      // thinks anybody sees it: it was presented (.claude/rules/workers.md).
      host?.addAudio(data.pcm);
      if (displayPaced) host?.render();
    } else if (data.type === "suspend") suspend(data.on);
    else if (data.type === "load") load(data.index, data.smooth);
    else {
      size = { width: data.width, height: data.height };
      host?.resize(data.width, data.height);
    }
  } catch (error) {
    fatal(error);
  }
};
