// A DOOM session on Linux: its engine is a program, in a process of its own
// (sdk/platform/native/linux/engine/doom/doom.c). It keeps its settings and
// saved games where the browser's has them; its match goes through the socket
// that its caller opens for it, here.
import type { Canvas } from "../../../gui/toolkit.ts";
import type { StartEngine } from "../../../platform/native/linux/engine/contract.ts";
import { bindEngineInput } from "../../internal/engine-input.ts";
import { bindEnginePads, showEngine } from "../../internal/engine-view.ts";
import type { WorkerSocket } from "../../worker-websocket.ts";
import type { DoomEngine, DoomLaunch, DoomSession } from "./engine.ts";
import { selectWads } from "./wads.ts";

const SAY = { open: 0, bytes: 1, closed: 2 } as const;
const HEAR = { open: 0, bytes: 1 } as const;
/** It draws no larger than this on a side (screen.c). */
const LARGEST = 2400;

/** Where things are on this computer. */
export interface DoomPlaces {
  readonly start: StartEngine;
  /** The engines' programs. */
  readonly engines: string;
  /** Its settings and saved games. */
  readonly saves: string;
  /** The game that comes with it. */
  shareware(): Promise<Uint8Array>;
  /** Puts files in a folder that is there until it is let go. */
  lend(
    files: readonly { readonly name: string; readonly bytes: Uint8Array }[],
  ): Promise<{ readonly folder: string; release(): Promise<void> }>;
}

async function start(places: DoomPlaces, canvas: Canvas, launch: DoomLaunch): Promise<DoomSession> {
  const { signal } = launch;
  const content = selectWads(await places.shareware(), launch.files);
  const wads = await places.lend(content.files);
  if (signal.aborted) await wads.release();
  signal.throwIfAborted();

  let socket: WorkerSocket | null = null;
  const connect = (url: string) => {
    const closed = () => {
      engine.say(SAY.closed);
    };
    if (!launch.socket) {
      closed();
      return;
    }
    socket = launch.socket(url);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      engine.say(SAY.open);
    });
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (event.data instanceof ArrayBuffer) engine.say(SAY.bytes, new Uint8Array(event.data));
    });
    socket.addEventListener("close", closed);
  };

  const view = showEngine(
    canvas,
    places.start,
    {
      program: `${places.engines}/doom`,
      words: [wads.folder, places.saves, ...content.arguments, ...(launch.arguments ?? [])],
      label: "DOOM",
      pixels: LARGEST * ((LARGEST * 3) / 4),
      own(kind, bytes) {
        if (kind === HEAR.open) connect(new TextDecoder().decode(bytes));
        else if (kind === HEAR.bytes) socket?.send(bytes);
      },
    },
    launch.onFailure,
  );
  const { engine } = view;
  const release = bindEngineInput(canvas, view);
  const pads = bindEnginePads(engine);
  let disposal: Promise<void> | null = null;
  const dispose = () =>
    (disposal ??= (async () => {
      signal.removeEventListener("abort", abort);
      release();
      pads.close();
      // It says goodbye to its match as it ends.
      await view.dispose();
      socket?.close();
      await wads.release();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await view.ready;
    signal.throwIfAborted();
  } catch (error) {
    await dispose();
    throw error;
  }
  canvas.focus();
  return { dispose };
}

export const linuxDoom = (places: DoomPlaces): DoomEngine => ({
  start: (canvas, launch) => start(places, canvas, launch),
});
