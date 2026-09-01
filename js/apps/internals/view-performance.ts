// view-performance.ts — the Performance tab: two Task-Manager-style panels
// (CPU frame time, JS heap): a 72px vertical live meter + a scrolling 60s
// spark bar-chart + a numeric strip. Sampling (rAF loop, PerformanceObserver
// longtask entries, performance.memory) lives in sys-driver.ts — none of
// those resolve under the no-DOM gate's webworker lib — so this file only
// receives plain sample objects and draws them via the Canvas widget.

import {
  Box,
  RBox as RetainedBox,
  Label,
  StatusBar,
  Canvas,
  Panel,
  signal,
  computed,
  rAccent,
  rForeground,
  fr,
  px,
  type CanvasSize,
} from "../../../sdk/gui/toolkit.ts";
import { ditherPattern } from "../../../sdk/gui/dither.ts";
import { formatBytes, PERF_FRAME_BUF, type PerfSample, type PerfNumbers } from "./store.ts";
import { startPerfMonitor } from "./sys-driver.ts";

const FRAME_BUF = PERF_FRAME_BUF;
const CPU_MAX_MS = 50;
// Fills are Bayer halftones (sdk/gui/dither.ts — the usage-sunburst look);
// each mark keeps a solid cap line so the reading edge stays crisp.
const DITHER_DENSITY = 0.5;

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
    (ctx, size) => {
      const s = sample.get();
      drawVMeter(ctx, size, Math.min(1, s.shownFrameTime / CPU_MAX_MS), cpuColor(s.shownFrameTime));
    },
    (ctx, size) => {
      const s = sample.get();
      drawSpark(
        ctx,
        size,
        s,
        (v) => v.frames,
        (v) => v / CPU_MAX_MS,
        cpuColor,
      );
    },
  );
  const mem = buildPanel(
    "Memory",
    (ctx, size) => {
      const s = sample.get();
      drawVMeter(ctx, size, s.shownHeapPct, memColor(s.shownHeapPct));
    },
    (ctx, size) => {
      const s = sample.get();
      drawSpark(
        ctx,
        size,
        s,
        (v) => v.memHist,
        (v) => v,
        memColor,
      );
    },
  );

  cpu.stats.bindText(
    computed(() => {
      const n = numbers.get();
      return (
        `frame ${n.lastFrame.toFixed(1)}ms (${n.fps.toFixed(0)} fps) · ` +
        `60s peak ${n.peak.toFixed(1)}ms · ${n.cores || "?"} cores · ` +
        `${n.longTaskCount} long task${n.longTaskCount === 1 ? "" : "s"}`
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
        ? `~${n.deviceMemory} GB device memory · JS heap stats unavailable in this browser`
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
    onSample: (s: Sample) => sample.set(s),
    onNumbers: (n: Numbers) => numbers.set(n),
  });
  root.own(stop);

  return root;
}

interface PerfPanel {
  panel: Panel;
  stats: Label;
}
function buildPanel(
  title: string,
  paintMeter: (ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void,
  paintSpark: (ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void,
): PerfPanel {
  // .mon-perf-vmeter / .mon-perf-spark — accent-.06 face, accent-.2 border.
  const vmeter = new Canvas()
    .w(72)
    .h(96)
    .boxBorder()
    .bg(rAccent(0.06))
    .border(rAccent(0.2))
    .paint(paintMeter);
  const spark = new Canvas()
    .wFull()
    .h(96)
    .boxBorder()
    .bg(rAccent(0.06))
    .border(rAccent(0.2))
    .paint(paintSpark);
  // .mon-perf-row — 72px meter track + 1fr spark.
  const row = new RetainedBox()
    .gridTracks([px(72), fr(1)])
    .gap(8)
    .items("stretch")
    .child(vmeter)
    .child(spark);
  // .mon-perf-stats
  const stats = new Label().size(14).tabularNums().color(rForeground(0.9));
  const panel = new Panel(title).child(row).child(stats);
  return { panel, stats };
}

function cpuColor(ft: number): string {
  return ft < 20
    ? "rgba(80, 200, 120, 0.75)"
    : ft < 33
      ? "rgba(220, 180, 80, 0.85)"
      : "rgba(220, 80, 80, 0.9)";
}
function memColor(pct: number): string {
  return pct < 0.5
    ? "rgba(80, 160, 220, 0.75)"
    : pct < 0.8
      ? "rgba(220, 180, 80, 0.85)"
      : "rgba(220, 80, 80, 0.9)";
}

function drawVMeter(
  ctx: OffscreenCanvasRenderingContext2D,
  size: CanvasSize,
  pct: number,
  color: string,
): void {
  const { w, h } = size;
  ctx.clearRect(0, 0, w, h);
  const bh = Math.max(0, Math.min(1, pct)) * h;
  ctx.fillStyle = ditherPattern(ctx, color, DITHER_DENSITY) ?? color;
  ctx.fillRect(2, h - bh, w - 4, bh);
  if (bh > 2) {
    ctx.fillStyle = color;
    ctx.fillRect(2, h - bh, w - 4, 2);
  }
  // Tick lines at 25/50/75% — Task Manager style (classic color kept).
  ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
  ctx.lineWidth = 1;
  for (const r of [0.25, 0.5, 0.75]) {
    const y = h - r * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

function drawSpark(
  ctx: OffscreenCanvasRenderingContext2D,
  size: CanvasSize,
  s: Sample,
  buf: (s: Sample) => Float32Array,
  valueToPct: (v: number) => number,
  colorFor: (v: number) => string,
): void {
  const { w, h } = size;
  ctx.clearRect(0, 0, w, h);
  const arr = buf(s);
  const n = Math.min(FRAME_BUF, s.frameCount);
  if (n === 0) return;
  const barW = w / FRAME_BUF;
  for (let i = 0; i < n; i++) {
    const idx = (s.frameIdx - n + i + FRAME_BUF) % FRAME_BUF;
    const v = arr[idx] ?? 0;
    const r = valueToPct(v);
    const bh = Math.max(0, Math.min(1, r)) * h;
    const color = colorFor(v);
    const bw = Math.max(1, barW - 0.5);
    ctx.fillStyle = ditherPattern(ctx, color, DITHER_DENSITY) ?? color;
    ctx.fillRect(i * barW, h - bh, bw, bh);
    if (bh > 1) {
      ctx.fillStyle = color;
      ctx.fillRect(i * barW, h - bh, bw, 1);
    }
  }
}
