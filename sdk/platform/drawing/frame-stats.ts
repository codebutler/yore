// Painting-canvas frame stats — how many frames a worker-painted canvas
// finished, and how long each took end to end.
//
//   localStorage["yore.canvas.frameStats"] = "1"   // then reload
//   yoreCanvasFrames.summary()                      // one row per canvas
//   yoreCanvasFrames.records(since)                 // raw frames since a time
//
// One record per Paint frame a canvas asked its drawing thread for, written
// when the thread answers `idle`:
//   - `askedAt`: when the canvas first wanted the frame (a refresh that waited
//     behind a running frame counts from the refresh, so the wait is in it);
//   - `sentAt` / `doneAt`: when the request went to the thread and when its
//     `idle` came back, on the page's clock;
//   - `messageMs`: time the thread spent handling the program's own messages
//     since its previous frame (deserializing and storing what to draw);
//   - `runMs`: the Paint handlers (recording the frame's commands);
//   - `flushMs`: the surface flush that submits them. On WebGL a flush hands
//     the work to the GPU and does not wait for it, so this is "flushed", not
//     "presented": GPU execution is not in any of these numbers;
//   - `flushed`: whether the frame reached the surface;
//   - `skipped`: refreshes folded into this frame while one was running.
//
// Generic: nothing here knows which app owns a canvas. Recording costs
// nothing unless the flag is set.

import { readPersistentValue } from "../renderer/persistent-storage.ts";
export type { DrawingFrameTiming } from "./thread.ts";

const FLAG = "yore.canvas.frameStats";
const KEEP = 4000;

export interface CanvasFrameRecord {
  readonly canvas: number | string;
  readonly askedAt: number;
  readonly sentAt: number;
  readonly doneAt: number;
  readonly messageMs: number | null;
  readonly runMs: number | null;
  readonly flushMs: number | null;
  readonly flushed: boolean;
  readonly skipped: number;
  readonly displayPaced: boolean;
}

let enabled: boolean | null = null;
const frames: CanvasFrameRecord[] = [];

/** Whether frame stats are being kept (read once per page). */
export function frameStatsEnabled(): boolean {
  if (enabled === null) {
    enabled = readPersistentValue(FLAG) === "1";
    if (enabled) install();
  }
  return enabled;
}

/** Keep one finished frame. */
export function recordCanvasFrame(record: CanvasFrameRecord): void {
  frames.push(record);
  if (frames.length > KEEP) frames.splice(0, frames.length - KEEP);
}

const pct = (values: number[], q: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? null;
};
const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

function summarize(since: number) {
  const byCanvas = new Map<number | string, CanvasFrameRecord[]>();
  for (const f of frames) {
    if (f.doneAt < since) continue;
    const list = byCanvas.get(f.canvas) ?? [];
    list.push(f);
    byCanvas.set(f.canvas, list);
  }
  return [...byCanvas.entries()].flatMap(([canvas, list]) => {
    const head = list[0];
    const tail = list.at(-1);
    if (!head || !tail) return [];
    const flushed = list.filter((f) => f.flushed);
    const first = head.sentAt;
    const last = tail.doneAt;
    const seconds = Math.max(0.001, (last - first) / 1000);
    const num = (pick: (f: CanvasFrameRecord) => number | null) =>
      list.map(pick).filter((v): v is number => v !== null);
    return {
      canvas,
      displayPaced: head.displayPaced,
      frames: list.length,
      flushed: flushed.length,
      skipped: list.reduce((n, f) => n + f.skipped, 0),
      flushedPerSecond: round(flushed.length / seconds),
      latencyP50: round(
        pct(
          num((f) => f.doneAt - f.askedAt),
          0.5,
        ),
      ),
      latencyP95: round(
        pct(
          num((f) => f.doneAt - f.askedAt),
          0.95,
        ),
      ),
      threadP95: round(
        pct(
          num((f) => f.doneAt - f.sentAt),
          0.95,
        ),
      ),
      messageP95: round(
        pct(
          num((f) => f.messageMs),
          0.95,
        ),
      ),
      runP95: round(
        pct(
          num((f) => f.runMs),
          0.95,
        ),
      ),
      flushP95: round(
        pct(
          num((f) => f.flushMs),
          0.95,
        ),
      ),
    };
  });
}

function install(): void {
  (globalThis as { yoreCanvasFrames?: unknown }).yoreCanvasFrames = {
    records: (since = 0) => frames.filter((f) => f.doneAt >= since),
    summary: (since = 0) => summarize(since),
    clear: () => void frames.splice(0),
  };
  console.info("[canvas-frames] keeping painting-canvas frame stats");
}
