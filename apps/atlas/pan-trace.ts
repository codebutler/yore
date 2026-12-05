// Atlas's pan trace: what each frame of a pan cost, end to end. Pure and
// headless (the clock is injected); map-canvas.ts feeds it when
// `localStorage["yore.atlas.panDebug"]="1"`, logs `[atlas-pan]` lines and
// publishes `yoreAtlasPan.dump()`.
//
// A pan is a run of pan draws with no gap longer than PAN_GAP_MS. Per pan it
// keeps every draw the page made (reuse or rebuild, and the main-thread
// stages of a rebuild), every frame the painter worker drew (recording time
// by step kind, paths and points stroked), and every answer a streamed
// source sent (round trip, the worker's own time, whether it was held or
// shown). The frame time a user sees is the gap between frames the worker
// finished; perf.ts keeps the per-draw records, this keeps the pans.

import { atIndex } from "./must.ts";

/** Gaps between pan draws longer than this start a new pan (ms). */
export const PAN_GAP_MS = 400;
const KEEP_PANS = 40;

export interface PanDraw {
  readonly at: number;
  readonly kind: "reuse" | "rebuild";
  readonly reason?: string;
  /** Main-thread ms by stage (tiles, backdrop, roads, overlays, labels, post…). */
  readonly stages: Readonly<Record<string, number>>;
  readonly mainMs: number;
  readonly features: number;
  readonly vertices: number;
}

export interface PanPaint {
  readonly at: number;
  /** Worker recording time and its split by step kind (ms). */
  readonly paintMs: number;
  readonly ops: Readonly<Record<string, number>>;
  readonly paths: number;
  readonly points: number;
  /** Paths the worker built for this paint (a new frame's, once). */
  readonly built: number;
  /** A frame that only moved the last build. */
  readonly shift: boolean;
  /** How the base was shown (map-worker.ts): a copy of a kept layer
   *  ("blit"), drawn into a new layer first ("record"), or drawn whole. */
  readonly layer?: "blit" | "record" | "none";
  /** A layer drawn over several paints was shown first in this one. */
  readonly swapped?: boolean;
  /** A layer is still being drawn in the background after this paint. */
  readonly more?: boolean;
  /** The layer shown was another key's, standing in (new content was
   *  still being drawn). */
  readonly standIn?: boolean;
}

export interface PanAnswer {
  readonly at: number;
  readonly source: string;
  /** Post to answer on the page's clock (ms). */
  readonly roundTrip: number;
  /** The worker's own time for the view: read, decode, simplify (ms). */
  readonly workerMs: number;
  readonly held: boolean;
  readonly points: number;
}

export interface PanSummary {
  readonly zoom: number;
  readonly startedAt: number;
  readonly ms: number;
  readonly draws: number;
  readonly rebuilds: number;
  readonly reasons: Readonly<Record<string, number>>;
  /** Frames the worker finished, and the gaps between them (ms). */
  readonly frames: number;
  readonly frameP50: number;
  readonly frameP95: number;
  readonly frameMax: number;
  readonly paintP50: number;
  readonly paintP95: number;
  readonly paintMax: number;
  /** Recording p95 of a frame's first paint (paths built) and of the pans that only moved it. */
  readonly firstP95: number;
  readonly shiftP95: number;
  /** Mean recording ms per frame by step kind. */
  readonly ops: Readonly<Record<string, number>>;
  readonly pathsMax: number;
  readonly pointsMax: number;
  /** Paints that drew a new layer, and their recording p95/max (ms). */
  readonly layerRecords: number;
  readonly recordP95: number;
  readonly recordMax: number;
  /** Layers drawn in the background and swapped in. */
  readonly swaps: number;
  /** Paints that showed a stale layer while new content was drawn. */
  readonly standIns: number;
  /** Main-thread ms of every draw summed, its longest, and the rebuild stage means. */
  readonly mainBusy: number;
  readonly mainMax: number;
  readonly stages: Readonly<Record<string, number>>;
  readonly featuresMax: number;
  readonly verticesMax: number;
  readonly answers: number;
  readonly held: number;
  readonly roundTripP95: number;
  readonly workerP95: number;
}

interface Pan {
  zoom: number;
  start: number;
  last: number;
  draws: PanDraw[];
  paints: PanPaint[];
  answers: PanAnswer[];
}

export interface PanTrace {
  /** A draw the page made and what asked for it (perf.ts triggers): a pan
   *  starts or continues one; a streamed answer's or overlay's draw joins
   *  the pan in progress; anything else (a zoom, a resize) ends it. */
  draw(trigger: string, zoom: number, d: Omit<PanDraw, "at">): void;
  paint(p: Omit<PanPaint, "at">): void;
  answer(a: Omit<PanAnswer, "at">): void;
  /** The pan in progress (if any) and those before it, newest last. */
  pans(): PanSummary[];
  /** The raw records of the newest pan. */
  last(): { draws: PanDraw[]; paints: PanPaint[]; answers: PanAnswer[] } | null;
  clear(): void;
}

function pct(values: readonly number[], q: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return atIndex(sorted, Math.max(0, Math.ceil(q * sorted.length) - 1));
}
const round = (v: number): number => Math.round(v * 100) / 100;

export function summarizePan(p: Pan): PanSummary {
  const gaps: number[] = [];
  for (let i = 1; i < p.paints.length; i++)
    gaps.push(atIndex(p.paints, i).at - atIndex(p.paints, i - 1).at);
  const paintMs = p.paints.map((x) => x.paintMs);
  const ops: Record<string, number> = {};
  for (const x of p.paints)
    for (const [k, v] of Object.entries(x.ops)) ops[k] = (ops[k] ?? 0) + v / p.paints.length;
  const rebuilds = p.draws.filter((d) => d.kind === "rebuild");
  const reasons: Record<string, number> = {};
  for (const d of rebuilds) reasons[d.reason ?? "?"] = (reasons[d.reason ?? "?"] ?? 0) + 1;
  const stages: Record<string, number> = {};
  for (const d of rebuilds)
    for (const [k, v] of Object.entries(d.stages))
      stages[k] = (stages[k] ?? 0) + v / rebuilds.length;
  const main = p.draws.map((d) => d.mainMs);
  const max = (xs: readonly number[]) => xs.reduce((a, b) => Math.max(a, b), 0);
  const roundAll = (o: Record<string, number>) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));
  return {
    zoom: p.zoom,
    startedAt: round(p.start),
    ms: round(p.last - p.start),
    draws: p.draws.length,
    rebuilds: rebuilds.length,
    reasons,
    frames: p.paints.length,
    frameP50: round(pct(gaps, 0.5)),
    frameP95: round(pct(gaps, 0.95)),
    frameMax: round(max(gaps)),
    paintP50: round(pct(paintMs, 0.5)),
    paintP95: round(pct(paintMs, 0.95)),
    paintMax: round(max(paintMs)),
    firstP95: round(
      pct(
        p.paints.filter((x) => !x.shift).map((x) => x.paintMs),
        0.95,
      ),
    ),
    shiftP95: round(
      pct(
        p.paints.filter((x) => x.shift).map((x) => x.paintMs),
        0.95,
      ),
    ),
    ops: roundAll(ops),
    pathsMax: max(p.paints.map((x) => x.paths)),
    layerRecords: p.paints.filter((x) => x.layer === "record").length,
    recordP95: round(
      pct(
        p.paints.filter((x) => x.layer === "record").map((x) => x.paintMs),
        0.95,
      ),
    ),
    recordMax: round(max(p.paints.filter((x) => x.layer === "record").map((x) => x.paintMs))),
    swaps: p.paints.filter((x) => x.swapped).length,
    standIns: p.paints.filter((x) => x.standIn).length,
    pointsMax: max(p.paints.map((x) => x.points)),
    mainBusy: round(main.reduce((a, b) => a + b, 0)),
    mainMax: round(max(main)),
    stages: roundAll(stages),
    featuresMax: max(rebuilds.map((d) => d.features)),
    verticesMax: max(rebuilds.map((d) => d.vertices)),
    answers: p.answers.length,
    held: p.answers.filter((a) => a.held).length,
    roundTripP95: round(
      pct(
        p.answers.map((a) => a.roundTrip),
        0.95,
      ),
    ),
    workerP95: round(
      pct(
        p.answers.map((a) => a.workerMs),
        0.95,
      ),
    ),
  };
}

/** A pan trace over `now` (ms). Keeps the newest KEEP_PANS pans. */
export function createPanTrace(now: () => number): PanTrace {
  const done: Pan[] = [];
  let current: Pan | null = null;
  // Paints and answers belong to the pan whose draws they follow, up to the gap.
  const open = (t: number): Pan | null =>
    current && t - current.last <= PAN_GAP_MS ? current : null;
  return {
    draw(trigger, zoom, d) {
      const t = now();
      const joins = trigger === "tile" || trigger === "overlay";
      if (trigger !== "pan" && !(joins && open(t)?.zoom === zoom)) {
        // A draw for another reason (a zoom, a resize) ends the pan.
        if (current) done.push(current);
        current = null;
        return;
      }
      let p = open(t);
      if (!p || p.zoom !== zoom) {
        if (current) done.push(current);
        p = current = { zoom, start: t, last: t, draws: [], paints: [], answers: [] };
        if (done.length > KEEP_PANS) done.shift();
      }
      p.last = t;
      p.draws.push({
        at: t,
        ...d,
        ...(trigger === "pan" ? {} : { reason: `${trigger}:${d.reason ?? ""}` }),
      });
    },
    paint(x) {
      const t = now();
      const p = open(t);
      if (!p) return;
      p.last = Math.max(p.last, t);
      p.paints.push({ at: t, ...x });
    },
    answer(a) {
      const t = now();
      const p = open(t);
      if (p) p.answers.push({ at: t, ...a });
    },
    pans: () => [...done, ...(current ? [current] : [])].map(summarizePan),
    last: () => {
      const p = current ?? done.at(-1) ?? null;
      return p ? { draws: p.draws, paints: p.paints, answers: p.answers } : null;
    },
    clear() {
      done.length = 0;
      current = null;
    },
  };
}
