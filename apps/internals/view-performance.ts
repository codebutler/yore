// view-performance.ts — the Performance tab: two Task-Manager-style panels
// (CPU frame time, JS heap): a 72px vertical live meter + a scrolling 60s
// spark bar-chart + a numeric strip. Sampling (rAF loop, PerformanceObserver
// longtask entries, performance.memory) lives in sys-driver.ts — none of
// those resolve under the no-DOM gate's webworker lib — so this file only
// receives plain sample objects and draws them via the Canvas widget. The
// meters submit closed rectangle pictures to the shared drawing thread;
// the main thread never allocates or rasterizes their pixels.

import {
  Box,
  StatusBar,
  Canvas,
  signal,
  computed,
  accentColor as accent,
  foregroundColor as fg,
  fr,
  px,
  rgbColor,
  effect,
  type ReadSignal,
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { formatBytes, PERF_FRAME_BUF, type PerfSample, type PerfNumbers } from "./store.ts";
import { startPerfMonitor } from "./sys-driver.ts";
import { canvasPicture, type PictureCommand } from "../../sdk/gui/canvas-surface.ts";

const FRAME_BUF = PERF_FRAME_BUF;
const CPU_MAX_MS = 50;
type Sample = PerfSample;
type Numbers = PerfNumbers;

export function buildPerformanceTab(): Box {
  const sample = signal<Sample>({
    frames: new Float32Array(FRAME_BUF),
    memHist: new Float32Array(FRAME_BUF),
    frameIdx: 0,
    frameCount: 0,
    shownFrameTime: 0,
    shownHeapPct: 0,
  });
  const numbers = signal<Numbers>({
    lastFrame: 0,
    fps: 0,
    peak: 0,
    cores: 0,
    longTaskCount: 0,
    heap: null,
    deviceMemory: null,
  });

  const cpu = buildPanel(
    "CPU (frame time)",
    computed(() =>
      drawVMeter(
        72,
        96,
        Math.min(1, sample.get().shownFrameTime / CPU_MAX_MS),
        cpuColor(sample.get().shownFrameTime),
      ),
    ),
    computed(() =>
      drawSpark(
        320,
        96,
        sample.get(),
        (v) => v.frames,
        (v) => v / CPU_MAX_MS,
        cpuColor,
      ),
    ),
  );
  const mem = buildPanel(
    "Memory",
    computed(() =>
      drawVMeter(72, 96, sample.get().shownHeapPct, memColor(sample.get().shownHeapPct)),
    ),
    computed(() =>
      drawSpark(
        320,
        96,
        sample.get(),
        (v) => v.memHist,
        (v) => v,
        memColor,
      ),
    ),
  );

  cpu.stats.bindText(
    computed(() => {
      const n = numbers.get();
      return (
        `frame ${n.lastFrame.toFixed(1)}ms (${n.fps.toFixed(0)} fps) · ` +
        `60s peak ${n.peak.toFixed(1)}ms · ${String(n.cores || "?")} cores · ` +
        `${String(n.longTaskCount)} long task${n.longTaskCount === 1 ? "" : "s"}`
      );
    }),
  );
  mem.stats.bindText(
    computed(() => {
      const n = numbers.get();
      if (n.heap) {
        const pct = n.heap.total ? n.heap.used / n.heap.total : 0;
        return (
          `${formatBytes(n.heap.used)} used / ${formatBytes(n.heap.total)} committed ` +
          `(${(pct * 100).toFixed(1)}%) · ${formatBytes(n.heap.limit)} cap`
        );
      }
      return n.deviceMemory
        ? `~${String(n.deviceMemory)} GB device memory · JS heap stats unavailable in this browser`
        : "memory stats unavailable in this browser";
    }),
  );

  // .mon-perf-scroll
  const scroll = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .scroll()
    .padY(10)
    .padX(12)
    .gap(10)
    .selectable()
    .child(cpu.panel)
    .child(mem.panel);
  // .mon-bus-footer
  const footer = new StatusBar()
    .tabularNums()
    .text('Live samples · "frame time" measures main-thread responsiveness, not OS CPU');
  // .mon-perf-body
  const root = new Box().flexCol().fill().minH(0).child(scroll).child(footer);

  const stop = startPerfMonitor({
    onSample: (s: Sample) => {
      sample.set(s);
    },
    onNumbers: (n: Numbers) => {
      numbers.set(n);
    },
  });
  root.own(stop);

  return root;
}

interface PerfPanel {
  panel: Frame;
  stats: Text;
}
function buildPanel(
  title: string,
  meter: ReadSignal<readonly PictureCommand[]>,
  sparkScene: ReadSignal<readonly PictureCommand[]>,
): PerfPanel {
  // .mon-perf-vmeter / .mon-perf-spark — accent-.06 face, accent-.2 border.
  const vmeter = pictured(
    new Canvas().w(72).h(96).boxBorder().background(accent(0.06)).border(accent(0.2)),
    72,
    96,
    meter,
  );
  const spark = pictured(
    new Canvas().wFull().h(96).boxBorder().background(accent(0.06)).border(accent(0.2)),
    320,
    96,
    sparkScene,
  );
  // .mon-perf-row — 72px meter track + 1fr spark.
  const row = new Box()
    .gridTracks([px(72), fr(1)])
    .gap(8)
    .items("stretch")
    .child(vmeter)
    .child(spark);
  // .mon-perf-stats
  const stats = new Text().size(14).tabularNums().foreground(fg(0.9));
  const panel = new Frame(title).look("panel").child(row).child(stats);
  return { panel, stats };
}

/** Keep the chart's fixed coordinate space when its layout box stretches. */
function pictured(
  canvas: Canvas,
  width: number,
  height: number,
  picture: ReadSignal<readonly PictureCommand[]>,
): Canvas {
  canvas.backing(width, height);
  canvas.own(
    effect(() => {
      canvasPicture(canvas, picture.get());
    }),
  );
  return canvas;
}

/** A filled rectangle in the renderer-neutral picture vocabulary. */
function rect(
  x: number,
  y: number,
  width: number,
  height: number,
  color: ReturnType<typeof cpuColor>,
): PictureCommand {
  return {
    op: "rect",
    x,
    y,
    width,
    height,
    paint: {
      color: color.toString(),
      alpha: 1,
      mode: "fill",
      strokeWidth: 1,
      cap: "butt",
      join: "miter",
      miter: 4,
      antialias: true,
      blend: "sourceOver",
      shader: null,
      pathEffect: null,
      maskFilter: null,
      imageFilter: null,
    },
  };
}

function cpuColor(ft: number) {
  return ft < 20
    ? rgbColor(80, 200, 120, 0.75)
    : ft < 33
      ? rgbColor(220, 180, 80, 0.85)
      : rgbColor(220, 80, 80, 0.9);
}
function memColor(pct: number) {
  return pct < 0.5
    ? rgbColor(80, 160, 220, 0.75)
    : pct < 0.8
      ? rgbColor(220, 180, 80, 0.85)
      : rgbColor(220, 80, 80, 0.9);
}

function drawVMeter(
  w: number,
  h: number,
  pct: number,
  color: ReturnType<typeof cpuColor>,
): readonly PictureCommand[] {
  const rects: PictureCommand[] = [];
  const bh = Math.max(0, Math.min(1, pct)) * h;
  if (bh > 0) rects.push(rect(2, h - bh, w - 4, bh, color));
  if (bh > 2) rects.push(rect(2, h - bh, w - 4, 2, color.withOpacity(1)));
  // Tick lines at 25/50/75% — Task Manager style (classic color kept): a
  // 1px line centred on y, as a canvas strokes one.
  for (const r of [0.25, 0.5, 0.75]) {
    const y = h - r * h;
    rects.push(rect(0, y - 0.5, w, 1, rgbColor(255, 255, 255, 0.15)));
  }
  return rects;
}

function drawSpark(
  w: number,
  h: number,
  s: Sample,
  buf: (s: Sample) => Float32Array,
  valueToPct: (v: number) => number,
  colorFor: (v: number) => ReturnType<typeof cpuColor>,
): readonly PictureCommand[] {
  const rects: PictureCommand[] = [];
  const arr = buf(s);
  const n = Math.min(FRAME_BUF, s.frameCount);
  if (n === 0) return rects;
  const barW = w / FRAME_BUF;
  for (let i = 0; i < n; i++) {
    const idx = (s.frameIdx - n + i + FRAME_BUF) % FRAME_BUF;
    const v = arr[idx] ?? 0;
    const r = valueToPct(v);
    const bh = Math.max(0, Math.min(1, r)) * h;
    const color = colorFor(v);
    const bw = Math.max(1, barW - 0.5);
    if (bh > 0) rects.push(rect(i * barW, h - bh, bw, bh, color));
    if (bh > 1) rects.push(rect(i * barW, h - bh, bw, 1, color.withOpacity(1)));
  }
  return rects;
}
