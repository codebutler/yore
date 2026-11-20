// scripts/atlas/tiger/mem-debug.ts
// Per-stage memory probes for the TIGER disc build, off unless
// `ATLAS_MEM_DEBUG=1`. Each probe prints one `[atlas-mem]` line: the wall
// clock, the process's resident set now and its kernel peak so far
// (`maxRSS`), the cgroup's `anon` when there is one (a CI container: the
// number its memory limit counts), the JS heap and its capacity, the heap's
// extra memory (typed array storage) and, with `ATLAS_MEM_DEBUG=2`, the most
// numerous object types (the holders). Probes never collect garbage, so a
// flagged build runs the same program as an unflagged one.
//
// Probes fire at stage boundaries and every few hundred steps; a stage's
// worst moment between them is kept by `memWorst` (sampled at every step,
// with a label saying which step) and printed by `memWorstReport`.
//
//   ATLAS_MEM_DEBUG=1 bun scripts/atlas/build-tiger-edition.mjs … 2> mem.log
//
// macOS keeps the pages Bun frees resident (or compresses them) instead of
// returning them, so its RSS is a high-water mark; Linux returns them within
// a second or two. Measure a memory limit in a Linux container.
//
// Kept in the tree: a stage that grows is measured with it before anyone
// theorises about why (CLAUDE.md, "instrument before theorizing").

import { existsSync, readFileSync } from "node:fs";
import { heapStats } from "bun:jsc";

const level = Number(process.env["ATLAS_MEM_DEBUG"] ?? "0") || 0;

/** Whether probes print. */
export const memDebug = level > 0;

const mb = (b: number): string => `${String(Math.round(b / 1048576))}MB`;

const CGROUP_STAT = "/sys/fs/cgroup/memory.stat";
const hasCgroup = memDebug && existsSync(CGROUP_STAT);

/** The cgroup's anonymous memory, bytes, or null outside a cgroup v2 container. */
function cgroupAnon(): number | null {
  if (!hasCgroup) return null;
  const m = /^anon (\d+)$/m.exec(readFileSync(CGROUP_STAT, "utf8"));
  return m ? Number(m[1]) : null;
}

/** One `[atlas-mem]` line for `stage` (nothing unless `ATLAS_MEM_DEBUG`). */
export function memProbe(stage: string): void {
  if (!memDebug) return;
  const m = process.memoryUsage();
  const peak = process.resourceUsage().maxRSS * 1024;
  const h = heapStats();
  const anon = cgroupAnon();
  let line =
    `[atlas-mem] ${new Date().toISOString().slice(11, 19)} ${stage}: rss ${mb(m.rss)} peak ${mb(peak)}` +
    (anon === null ? "" : ` anon ${mb(anon)}`) +
    ` heap ${mb(m.heapUsed)}/${mb(h.heapCapacity)} extra ${mb(h.extraMemorySize)} objects ${String(h.objectCount)}`;
  if (level >= 2) {
    const top = Object.entries(h.objectTypeCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([t, n]) => `${t}×${String(n)}`)
      .join(" ");
    line += ` | ${top}`;
  }
  console.error(line);
}

const worst = new Map<string, { rss: number; heap: number; label: string }>();

/**
 * Samples memory at one step of `stage` (a bucket, a county), keeping the
 * stage's largest resident set and the step it was seen at.
 */
export function memWorst(stage: string, label: () => string): void {
  if (!memDebug) return;
  const m = process.memoryUsage();
  const w = worst.get(stage);
  if (!w || m.rss > w.rss) worst.set(stage, { rss: m.rss, heap: m.heapUsed, label: label() });
}

/** Prints and forgets `stage`'s worst step. */
export function memWorstReport(stage: string): void {
  if (!memDebug) return;
  const w = worst.get(stage);
  worst.delete(stage);
  if (w)
    console.error(
      `[atlas-mem] ${new Date().toISOString().slice(11, 19)} ${stage} worst: rss ${mb(w.rss)} heap ${mb(w.heap)} at ${w.label}`,
    );
}
