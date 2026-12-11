// The layout oracle — is an incremental flush the layout a full one makes?
//
//   localStorage["yore.skia.layoutVerify"] = "1"   // then reload
//   yoreSkiaLayoutVerify.dump()                     // flushes checked, mismatches
//   YORE_SKIA_LAYOUT_VERIFY=1                       // the same, in a native host
//   bun test --preload ./sdk/platform/renderer/skia-layout-verify.preload.ts …
//                                                   // every test's flushes; a difference throws
//
// Why it exists: a flush visits only what changed (the scene's log, the boxes
// Yoga flagged, the scrollers above them). Every one of those shortcuts is a
// claim that the rest is as it was. With this on, each `EngineSceneLayout`
// keeps a shadow layout fed the same flushes with every shortcut off (styles
// forgotten, the structure checked whole, every node styled, every box read
// back), and after each flush the two are compared node by node, exactly,
// with the Window body viewports; the revisions are checked to have advanced
// wherever the shadow's result changed. A fresh layout cannot be the oracle:
// which scroll bars show depends on what was laid out before.
//
// It costs a second layout and a comparison of every node a flush, so it is
// for a verifying run, never a measuring one.

import { debugFlag } from "../perf-debug.ts";

const FLAG = "yore.skia.layoutVerify";

export type LayoutVerifyMode = "off" | "count" | "throw";

interface VerifyStats {
  flushes: number;
  /** Of those, the flushes a layout worker checked. */
  workerFlushes: number;
  mismatched: number;
  mismatches: number;
  first: string[];
}

const stats: VerifyStats = {
  flushes: 0,
  workerFlushes: 0,
  mismatched: 0,
  mismatches: 0,
  first: [],
};
let forced: LayoutVerifyMode | null = null;
let boundSwitch: (() => boolean) | null = null;
let installed = false;

/** Bind a host's own switch for the oracle (`on()` true turns it on), beside
 *  the storage key. Returns the unbind. */
export function bindLayoutVerifySwitch(on: () => boolean): () => void {
  boundSwitch = on;
  return () => {
    if (boundSwitch === on) boundSwitch = null;
  };
}

/** Turn the oracle on or off whatever the flag says: a test throws on a
 *  mismatch, a layout worker (which has no storage) follows its page. Null
 *  returns to the flag. */
export function setLayoutVerify(mode: LayoutVerifyMode | null): void {
  forced = mode;
}

export function layoutVerifyMode(): LayoutVerifyMode {
  const mode = forced ?? (boundSwitch?.() === true || debugFlag(FLAG) ? "count" : "off");
  if (mode !== "off" && !installed) {
    installed = true;
    (globalThis as { yoreSkiaLayoutVerify?: unknown }).yoreSkiaLayoutVerify = {
      reset() {
        stats.flushes = stats.workerFlushes = stats.mismatched = stats.mismatches = 0;
        stats.first = [];
      },
      dump() {
        const summary = layoutVerifyCounts();
        console.log("[skia-layoutVerify]", JSON.stringify(summary));
        return summary;
      },
    };
  }
  return mode;
}

/** The oracle's running counts: a harness reads them (never a verdict from
 *  zero flushes checked). */
export function layoutVerifyCounts(): {
  readonly flushes: number;
  readonly workerFlushes: number;
  readonly mismatched: number;
  readonly mismatches: number;
  readonly first: readonly string[];
} {
  return { ...stats, first: [...stats.first] };
}

/** Counts from elsewhere (a layout worker's) join this thread's. */
export function addLayoutVerifyCounts(counts: {
  readonly flushes: number;
  readonly mismatches: readonly string[];
  readonly worker?: boolean;
}): void {
  stats.flushes += counts.flushes;
  if (counts.worker) stats.workerFlushes += counts.flushes;
  if (!counts.mismatches.length) return;
  stats.mismatched++;
  stats.mismatches += counts.mismatches.length;
  for (const line of counts.mismatches) if (stats.first.length < 20) stats.first.push(line);
}

let shadowing = 0;

/** Run the shadow's flush. A test that counts what a layout calls (Yoga, a
 *  host's text measurement) asks `layoutVerifyShadowing()` and leaves the
 *  shadow's calls out, so it holds with the oracle on. */
export function shadowLayoutFlush(run: () => void): void {
  shadowing++;
  try {
    run();
  } finally {
    shadowing--;
  }
}

/** Whether the oracle's shadow layout is the one flushing now. */
export function layoutVerifyShadowing(): boolean {
  return shadowing > 0;
}

/** One checked flush: what differed from the shadow, one line each. */
export function noteLayoutVerify(mode: LayoutVerifyMode, mismatches: readonly string[]): void {
  addLayoutVerifyCounts({ flushes: 1, mismatches });
  if (!mismatches.length) return;
  const text = `[skia-layoutVerify] ${String(mismatches.length)} difference(s) from a full layout: ${mismatches.slice(0, 8).join("; ")}`;
  if (mode === "throw") throw new Error(text);
  console.warn(text);
}
