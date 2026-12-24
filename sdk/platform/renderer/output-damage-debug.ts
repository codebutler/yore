// Output-damage debugging. Enable before reload:
//   localStorage["yore.skia.outputDamageDebug"] = "1"   tints each frame's damage
//   localStorage["yore.skia.outputDamageVerify"] = "1"  checks each clipped frame
//                                                       against a full compose
//   localStorage["yore.skia.outputDamageVerifyDetail"] = "1"  (with verify) on a
//       mismatch, composes the roots one by one in full and under the clip and
//       logs the first root that differs ("first differing root"), and keeps
//       the presented and full pixels over the difference, inside the clip or
//       not, in `globalThis.yoreOutputDamageCrops` (the last 4)
// With either on, `yoreOutputDamage.dump()` logs the recent frames and
// `yoreOutputDamage.frames()` returns them. Log prefix `[skia-output-damage]`.
// Installed by the first `drawSurface`.
import { storageHost, storageHostBound } from "../storage-host.ts";
import { debugValue } from "../perf-debug.ts";
import type { ChangedBox } from "../drawing/picture-change.ts";
import type { Rect } from "./types.ts";

/** One composed frame, as the renderer saw it. */
export interface OutputDamageFrame {
  readonly frame: number;
  /** The buffer age the caller passed (0 when it passed none). */
  readonly age: 0 | 1;
  /** Device px: `"full"`, or the damaged rectangles (empty: nothing drawn). */
  readonly damage: "full" | readonly Rect[];
  /** Why the frame went full, when it did and the age was 1. */
  readonly fullBecause?: string;
  /** The oracle's answer: undefined when it did not run. */
  readonly verified?: "match" | "mismatch";
  /** Opaque regions (Task 12): the root ids of the shown roots that had
   *  one and of those wholly covered (not drawn, not presented); or why they
   *  were off this frame. */
  readonly occlusion?:
    | { readonly opaque: readonly number[]; readonly occluded: readonly number[] }
    | string;
}

const RECENT = 120;
let tint = false;
let verify = false;
let detail = false;
let installed = false;
let serial = 0;
const recent: OutputDamageFrame[] = [];
const totals = { verified: 0, mismatches: 0 };

/** Read the flags once and, when either is on, install `yoreOutputDamage`.
 *  Storage not bound yet, or a read that throws: read it at a later frame. */
export function installOutputDamageDebug(): void {
  if (installed || !storageHostBound()) return;
  let read: { tint: boolean; verify: boolean; detail: boolean };
  try {
    const local = storageHost().local;
    const wantsVerify = local.get("yore.skia.outputDamageVerify") === "1";
    read = {
      tint: local.get("yore.skia.outputDamageDebug") === "1",
      verify: wantsVerify,
      detail: wantsVerify && local.get("yore.skia.outputDamageVerifyDetail") === "1",
    };
  } catch {
    return;
  }
  installed = true;
  ({ tint, verify, detail } = read);
  if (tint || verify) exposeGlobal();
}

function exposeGlobal(): void {
  (globalThis as { yoreOutputDamage?: unknown }).yoreOutputDamage = {
    frames: () => recent.slice(),
    dump: () => {
      const counts = { frames: recent.length, full: 0, partial: 0, empty: 0, mismatches: 0 };
      for (const frame of recent) {
        if (frame.damage === "full") counts.full++;
        else if (frame.damage.length === 0) counts.empty++;
        else counts.partial++;
        if (frame.verified === "mismatch") counts.mismatches++;
      }
      console.log("[skia-output-damage] recent frames", counts, recent.slice());
      return counts;
    },
  };
}

/** The tint and verify flags. */
export function outputDamageDebug(): { tint: boolean; verify: boolean; detail: boolean } {
  return { tint, verify, detail };
}

/** Turn the flags on or off without storage (tests, and a console session
 *  that wants them without a reload). */
export function setOutputDamageDebug(flags: {
  tint?: boolean;
  verify?: boolean;
  detail?: boolean;
}): void {
  installed = true;
  if (flags.tint !== undefined) tint = flags.tint;
  if (flags.verify !== undefined) verify = flags.verify;
  if (flags.detail !== undefined) detail = flags.detail;
  if (tint || verify) exposeGlobal();
}

/** How many clipped frames, and pictures of canvases drawn over in a part, were
 *  checked against one drawn whole since the flags were reset, and how many
 *  differed. */
export function outputDamageTotals(): { readonly verified: number; readonly mismatches: number } {
  return { ...totals };
}

/** How often the count of checked pictures is logged. */
const TELL_EVERY = 200;

/** How much of the contrast at an edge a clip may change (`pictureDelta`). */
const CLIPPED_EDGE = 0.6;

/** The most any channel of `drawn`, drawn in parts, differs from `whole`, drawn
 *  at once, beyond what a clip does to an edge. Both are RGBA, `width` across.
 *
 *  CanvasKit works out a curve within a clip from the piece that is left of
 *  it, so single pixels on its edge are covered otherwise. Measured on
 *  CanvasKit alone (software, 1200 clips each): circles by up to 0.57 of the
 *  contrast around the pixel, rounded rectangles by 0.36, rectangles by one
 *  step, and none where the picture around is flat. So an edge pixel has that
 *  much room, and a flat place, where something left behind shows, has none.
 *  A sharp point of a free path can differ by more, and is told. (A line left
 *  behind along an edge has that room too: `leftBehind` finds it.) */
export function pictureDelta(drawn: Uint8Array, whole: Uint8Array, width: number): number {
  if (drawn.length !== whole.length) return Infinity;
  const row = width * 4;
  let most = 0;
  for (let i = 0; i < whole.length; i++) {
    const delta = Math.abs((drawn[i] ?? 0) - (whole[i] ?? 0));
    if (delta <= most) continue;
    let [low, high] = [255, 0];
    const x = Math.floor((i % row) / 4);
    for (let down = -row; down <= row; down += row)
      for (let across = -1; across <= 1; across++) {
        const near = whole[i + down + across * 4];
        if (near === undefined || x + across < 0 || x + across >= width) continue;
        low = Math.min(low, near);
        high = Math.max(high, near);
      }
    most = Math.max(most, delta - Math.floor((high - low) * CLIPPED_EDGE));
  }
  return most;
}

/** The most any channel of `after` differs from `before` outside `again`, the
 *  pixels that were drawn anew to make the one of the other: that much of the
 *  last picture was left behind. Both are drawn whole, so that no clip has
 *  changed an edge, and nothing may differ. */
export function leftBehind(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  again: ChangedBox,
): number {
  if (before.length !== after.length) return Infinity;
  let most = 0;
  for (let i = 0; i < after.length; i++) {
    const delta = Math.abs((before[i] ?? 0) - (after[i] ?? 0));
    if (delta <= most) continue;
    const pixel = i >> 2;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x < again.left || x >= again.right || y < again.top || y >= again.bottom) most = delta;
  }
  return most;
}

/** A canvas's picture that was drawn over in a part was compared with it drawn
 *  whole (verify): `delta` is their `pictureDelta`, or what was `leftBehind`
 *  where that is more. The oracle cannot
 *  see such a fault: both of its frames show that picture. */
export function noteCanvasCheck(canvas: number, delta: number): void {
  // A blur worked out within a clip rounds otherwise.
  const same = delta <= 2;
  totals.verified++;
  if (!same) {
    totals.mismatches++;
    console.warn("[skia-output-damage] a canvas's picture is not what it is drawn whole", {
      canvas,
      delta,
    });
  }
  if (totals.verified % TELL_EVERY === 0)
    console.log(
      `[skia-output-damage] ${String(totals.verified)} checked so far, ${String(totals.mismatches)} mismatches`,
    );
}

/** Forget every recorded frame and turn the flags off, to be read from
 *  storage again at the next frame (tests). The ring keeps
 *  only the last RECENT frames, so a file that left it full makes a later
 *  "frames since I started" slice come back empty. */
export function resetOutputDamageDebug(): void {
  installed = false;
  tint = false;
  verify = false;
  detail = false;
  serial = 0;
  totals.verified = totals.mismatches = 0;
  recent.length = 0;
}

/** Record a frame for `yoreOutputDamage`; nothing is kept while both flags are off. */
export function noteOutputDamageFrame(frame: Omit<OutputDamageFrame, "frame">): void {
  if (!tint && !verify) return;
  if (frame.verified) totals.verified++;
  if (frame.verified === "mismatch") {
    totals.mismatches++;
    console.warn("[skia-output-damage] mismatch", { frame: serial + 1, ...frame });
  }
  recent.push({ frame: ++serial, ...frame });
  if (recent.length > RECENT) recent.shift();
}

// The kill switch: every frame draws at age 0, so in full. The browser reads
// `localStorage["yore.skia.outputDamage"]="0"`; a host with a switch of its
// own (native: `YORE_SKIA_OUTPUT_DAMAGE=0`) binds a reader for it. Checked on
// every frame through `debugValue`, so an A/B needs no reload (it takes
// effect within a second).
let boundSwitch: (() => boolean) | null = null;

/** Bind a host's own kill switch: `disabled()` true draws every frame in
 *  full. Returns the unbind. */
export function bindOutputDamageSwitch(disabled: () => boolean): () => void {
  boundSwitch = disabled;
  return () => {
    if (boundSwitch === disabled) boundSwitch = null;
  };
}

/** Whether the kill switch is on: the bound host switch, or the storage key. */
export function outputDamageDisabled(): boolean {
  if (boundSwitch?.()) return true;
  return debugValue("yore.skia.outputDamage") === "0";
}

// Opaque regions' own switch, for an A/B of their increment alone:
// `localStorage["yore.skia.opaqueRegions"]="0"` (native:
// `YORE_SKIA_OPAQUE_REGIONS=0`, bound by the host) composes every root
// whatever covers it, as before opaque regions. The output-damage kill
// switch turns them off too (a full frame never subtracts them). Checked on
// every frame, like the kill switch.
let boundOpaqueSwitch: (() => boolean) | null = null;

/** Bind a host's own opaque-regions switch: `disabled()` true draws every
 *  root, covered or not. Returns the unbind. */
export function bindOpaqueRegionsSwitch(disabled: () => boolean): () => void {
  boundOpaqueSwitch = disabled;
  return () => {
    if (boundOpaqueSwitch === disabled) boundOpaqueSwitch = null;
  };
}

/** Whether opaque regions are off: the bound host switch, or the storage key. */
export function opaqueRegionsDisabled(): boolean {
  if (boundOpaqueSwitch?.()) return true;
  return debugValue("yore.skia.opaqueRegions") === "0";
}
