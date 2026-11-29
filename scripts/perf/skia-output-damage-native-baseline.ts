import { valueText } from "../../sdk/std/value-text.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Native Metal baseline for the Skia output-damage work (docs/perf/2026-11-skia-output-damage.md).
//
// Boots the real native desktop in this process (a real SDL window), opens the
// same app set as the browser baseline, injects the pointer through the desktop
// remote-input seam, and records the frame profiler's samples plus the Metal
// host's GPU times (tapped from the desktop's own poll loop so no SDL events
// are stolen): `gpuLatencyMs` (commit to present end, a pacing signal) and
// each frame's `gpuFrames` record (metal.mm `measureGpu`): `gpuBusyMs` (the
// union of Skia's command-buffer GPU spans plus the present buffer's: the
// frame's own GPU work, plus any late span from an earlier frame),
// `gpuFrameMs` (from the earlier of the marker at acquire and the frame's
// first Skia buffer, never before the previous frame's GPU work ended, to
// present end: the GPU idle while the CPU composed included), `gpuIdleGapMs`
// (`gpuFrameMs` less the in-window busy time, late spans excluded) and
// `gpuTailMs` (GPU work left after the CPU's final submit). The script
// sets YORE_SKIA_GPU_TIME=1, which turns the instrument on; production
// desktops leave it off.
//
//   bun scripts/perf/skia-output-damage-native-baseline.ts --library <libyore-skia.dylib> \
//     [--skip mail] [--load-ms 5000] [--out run.json] [--paint-trace]
//
// --paint-trace turns on `yore.skia.paintTraceDebug` and adds each load's
// `yoreSkiaPaint.dump()` (paint outcomes with reasons, frame causes).
// With --paint-trace each load also reports `moving`: per window root whose
// position changed, a tally of its traced outcomes with the inputs that
// changed (the dragged window's re-records and why).
// --fractional sends the sweeps' pointer positions unrounded; --no-snap turns
// the desktop's grid snap off (`yore.desktop.snap`).
// --loads hover,idle,drag picks the loads (default all three); --idle-ms sets
// the idle load's length (default --load-ms). With --paint-trace each load
// also reports `frameCauses`: every traced frame's cause kinds (the cause up
// to its first brace), each frame counted once per kind, and per 5 s (the
// in-page ring keeps 240 frames, so the script drains it every 500 ms).
// Every load counts the tray-pulse bus events (`yore.network.activity`,
// `yore.sharing.request`) and the YoreNet state at its start and end
// (`trayFlashes`); --flash-ms N emits `yore.network.activity` every N ms
// during the idle load (a stimulus: what one YoreNet traffic flash costs).
// --local key=value[,key=value…] (repeatable) sets storage keys before the desktop boots.
// --damage-verify turns on `yore.skia.damageVerify` and tallies each load's
// `[skia-damage]` checks (cached paths compared with a full paint).
// --pixel-check (after the loads, pointer parked) screenshots the desktop with
// picture caching on, off (`yoreSkiaPictures.enabled(false)`: every root paints
// direct) and on again, and reports the pixels that differ and their bounds.
//
// Output damage (Task 9). `--damage-verify` also turns on
// `yore.skia.outputDamageVerify` (each clipped frame checked against a full
// compose of the same state) and counts `[skia-output-damage] mismatch`
// warnings per load; each load's `outputDamage` tallies the frames
// `yoreOutputDamage.frames()` saw (full / partial / empty, verified match /
// mismatch). Every load reports `damage` from the profiler's per-frame note
// (age-1 frames, full frames, mean damaged fraction) and `gpuBusyMsPerSecond`
// (summed GPU busy over the load's wall time). More loads for `--loads`:
// `minimize` (genie minimize and restore Filer), `theme` (dark, then light),
// `resize` (the SDL window smaller, then back), `cube` (the desktop cube
// between two desktops: every frame full), `close` (close Calc, then Tasks),
// `maximize` (maximize and restore Filer: a morph), `sheet` (an alert sheet
// on Filer, shown and dismissed), `wobble` (a Filer drag with wobbly windows
// on, let go and grabbed again), `occlude` and `covered` (opaque regions,
// as the browser baseline's). Each load's `effectsDamage` counts the window
// effects' damage reads while one ran, bounded or full.
// `--pixel-check` also runs the present check: with damage on, the output
// texture is read between frames (what the screen shows), the kill switch
// (`YORE_SKIA_OUTPUT_DAMAGE=0`) draws the same state in full, and the two are
// diffed (`presentCheck`); a mark painted onto the texture first proves the
// read is of the kept pixels (`presentCheck.mark`). It needs the output
// texture (`YORE_METAL_OUTPUT_TEXTURE=1`); on the direct path every frame is
// full and there is nothing to check.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1];
};
/** Every value of a repeatable option (`--local a=1 --local b=2`). */
const args = (name: string) =>
  process.argv.flatMap((value, i) =>
    value === name && i + 1 < process.argv.length ? [process.argv[i + 1]] : [],
  );
const library = arg("--library");
if (!library) throw new Error("usage: --library <libyore-skia.dylib> [--skip a,b] [--out f]");
const skip = new Set((arg("--skip", "") ?? "").split(",").filter(Boolean));
const loadMs = Number(arg("--load-ms", "5000"));
const idleMs = Number(arg("--idle-ms", String(loadMs)));
const flashMs = Number(arg("--flash-ms", "0"));
const loads = new Set((arg("--loads", "hover,idle,drag") ?? "").split(","));
const out = arg("--out");
// --screenshot <png>: the desktop as it is after the loads (pointer parked),
// with output damage on: what the screen shows.
const screenshotPath = arg("--screenshot");
const paintTrace = process.argv.includes("--paint-trace");
const damageVerify = process.argv.includes("--damage-verify");
const pixelCheck = process.argv.includes("--pixel-check");
const fractional = process.argv.includes("--fractional");
const noSnap = process.argv.includes("--no-snap");
const outputDamage = { mismatches: 0, overflows: 0, first: [] as string[] };
if (damageVerify) {
  const warn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("[skia-output-damage] window effects"))
      outputDamage.overflows++;
    if (typeof args[0] === "string" && args[0].startsWith("[skia-output-damage] mismatch")) {
      outputDamage.mismatches++;
      if (outputDamage.first.length < 5)
        outputDamage.first.push(JSON.stringify(args.slice(1)).slice(0, 400));
    }
    warn(...args);
  };
}
const damage = {
  checks: 0,
  differs: 0,
  // Per check kind (`window`, `displayList`): checks and differences.
  kinds: {} as Record<string, { checks: number; differs: number }>,
  first: [] as string[],
};
if (damageVerify) {
  const info = console.info.bind(console);
  console.info = (...args: unknown[]) => {
    const line = typeof args[0] === "string" ? args[0] : "";
    if (line.startsWith("[skia-damage] ")) {
      damage.checks++;
      const kind = requiredFixtureValue(
        line.split(" ")[1],
        'Expected fixture value: line.split(" ")[1]',
      );
      const tally = (damage.kinds[kind] ??= { checks: 0, differs: 0 });
      tally.checks++;
      if (line.includes("DIFFERS")) {
        tally.differs++;
        damage.differs++;
        if (damage.first.length < 5) damage.first.push(line);
      }
      return;
    }
    info(...args);
  };
}
interface PaintTraceGlobal {
  dump(): unknown;
  reset(): void;
  frames(): {
    frame: number;
    causes: { cause: string }[];
    paints: {
      root: number;
      kind: string;
      outcome: string;
      geometry?: { left: number; top: number; changed: string };
    }[];
  }[];
}
/** Window roots that moved during the load: a tally of outcome and changed inputs. */
const movingWindows = (trace: PaintTraceGlobal) => {
  const byRoot = new Map<number, { left: number; top: number; key: string }[]>();
  for (const frame of trace.frames())
    for (const paint of frame.paints)
      if (paint.kind === "window" && paint.geometry) {
        const rows = byRoot.get(paint.root) ?? [];
        const { left, top, changed } = paint.geometry;
        rows.push({ left, top, key: paint.outcome + (changed ? ` [${changed}]` : "") });
        byRoot.set(paint.root, rows);
      }
  const moving: Record<number, Record<string, number>> = {};
  for (const [root, rows] of byRoot) {
    if (
      !rows.some(
        (r) =>
          r.left !== requiredFixtureValue(rows[0], "Expected fixture value: rows[0]").left ||
          r.top !== requiredFixtureValue(rows[0], "Expected fixture value: rows[0]").top,
      )
    )
      continue;
    const tally: Record<string, number> = {};
    for (const row of rows) tally[row.key] = (tally[row.key] ?? 0) + 1;
    moving[root] = tally;
  }
  return moving;
};
const paintTraceGlobal = () => (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint;
interface OutputDamageGlobal {
  frames(): {
    frame: number;
    age: number;
    damage: "full" | unknown[];
    fullBecause?: string;
    verified?: string;
    occlusion?: { opaque: readonly number[]; occluded: readonly number[] } | string;
  }[];
}
const outputDamageGlobal = () =>
  (globalThis as { yoreOutputDamage?: OutputDamageGlobal }).yoreOutputDamage;
// Every frame `yoreOutputDamage` saw during a load (it keeps only the last 120).
const damageFrames: {
  age: number;
  full: boolean;
  empty: boolean;
  fullBecause?: string;
  verified?: string;
  occluded: number;
}[] = [];
let lastDamageFrame = 0;
const drainDamage = () => {
  for (const f of outputDamageGlobal()?.frames() ?? [])
    if (f.frame > lastDamageFrame) {
      lastDamageFrame = f.frame;
      damageFrames.push({
        age: f.age,
        full: f.damage === "full",
        empty: f.damage !== "full" && f.damage.length === 0,
        ...(f.fullBecause ? { fullBecause: f.fullBecause } : {}),
        ...(f.verified ? { verified: f.verified } : {}),
        occluded: typeof f.occlusion === "object" ? f.occlusion.occluded.length : 0,
      });
    }
};

const { startNativeDesktop, createNativeStorage } = await import("../native/desktop.ts");
const { skiaFrameProfiler } = await import("../../sdk/platform/renderer/skia-performance.ts");
const { desktopRemoteInput } = await import("../../sdk/platform/desktop-remote-input.ts");
const apps = await import("../../sdk/system/apps.ts");
const bus = await import("../../sdk/system/bus.ts");
const yorenet = await import("../../sdk/system/yorenet.ts");
const flashes: { topic: string; at: number }[] = [];
for (const topic of ["yore.network.activity", "yore.sharing.request"])
  bus.on(topic, () => flashes.push({ topic, at: performance.now() }));
// Every traced frame of a load (the in-page ring keeps only the last 240).
const traced: { frame: number; causes: string[] }[] = [];
let lastTraced = -1;
const drainTrace = () => {
  for (const f of paintTraceGlobal()?.frames() ?? [])
    if (f.frame > lastTraced) {
      traced.push({ frame: f.frame, causes: f.causes.map((c) => c.cause) });
      lastTraced = f.frame;
    }
};

const profile = await mkdtemp(join(tmpdir(), "yore-damage-baseline-"));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** `promise`, or a rejection naming `what` after `ms`: a desktop that never
 *  answers fails the run instead of hanging it. */
const within = async <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`timed out after ${String(ms)} ms: ${what}`));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
/** Poll `ready` until it is true; throws with `what`, and the last error
 *  `ready` raised, after `ms`. */
const waitFor = async (what: string, ready: () => boolean, ms = 60000): Promise<void> => {
  const deadline = Date.now() + ms;
  let lastError: unknown = null;
  for (;;) {
    try {
      if (ready()) return;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline)
      throw new Error(
        `timed out waiting for ${what}${
          lastError
            ? ` (last error: ${lastError instanceof Error ? lastError.message : valueText(lastError)})`
            : ""
        }`,
      );
    await sleep(16);
  }
};
let desktop: Awaited<ReturnType<typeof startNativeDesktop>> | undefined;
try {
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  if (paintTrace) storage.local.set("yore.skia.paintTraceDebug", "1");
  if (noSnap) storage.local.set("yore.desktop.snap", "0");
  if (damageVerify) {
    storage.local.set("yore.skia.damageVerify", "1");
    storage.local.set("yore.skia.outputDamageVerify", "1");
  }
  if (pixelCheck) storage.local.set("yore.skia.pictureDebug", "1");
  for (const pair of args("--local").join(",").split(",").filter(Boolean))
    storage.local.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
  storage.dispose();
  // The native GPU-time instrument is opt-in; read when the window is made.
  process.env.YORE_SKIA_GPU_TIME = "1";
  desktop = await startNativeDesktop({ library, profile, bootUser: "Eric" });
  const sessionDesktop = desktop;
  await within(desktop.ready, 60000, "the native desktop");
  // Readiness, not timers: the taskbar is laid out.
  const { controlBounds } = await import("../../sdk/platform/display.ts");
  await waitFor("the taskbar", () => controlBounds("yore-taskbar") !== null);

  // Tap the desktop's own polling for the GPU times: one latency record per
  // completed present, keyed by the host's completed counter, and every
  // measured frame's GPU timing (each poll drains the ones since the last).
  const window = desktop.renderer.window;
  const gpu: { completed: number; gpuLatencyMs: number }[] = [];
  const gpuFrames: NonNullable<ReturnType<typeof window.poll>["gpuFrames"]>[number][] = [];
  const poll = window.poll.bind(window);
  (window as { poll: typeof window.poll }).poll = () => {
    const status = poll();
    const last = gpu.at(-1);
    if (status.gpuLatencyMs !== undefined && (!last || last.completed !== status.completed))
      gpu.push({
        completed: status.completed,
        gpuLatencyMs: status.gpuLatencyMs,
      });
    if (status.gpuFrames) gpuFrames.push(...status.gpuFrames);
    return status;
  };
  const status = poll();
  const environment = {
    surfacePixels: status.geometry.surfacePixels,
    geometry: status.geometry.geometry,
    scale: status.geometry.geometry.scale,
    cores: navigator.hardwareConcurrency,
    gpu: "Apple M1 Pro (Metal)",
    outputTexture: status.outputTexture ?? false,
    outputDamageKillSwitch: process.env.YORE_SKIA_OUTPUT_DAMAGE === "0",
  };
  // The surface of the last acquired frame: with the output texture on, the
  // texture itself, which holds what the screen shows between frames.
  let lastSurface: ReturnType<typeof window.acquireFrame>["surface"] | null = null;
  const readLastSurface = (): ReturnType<typeof window.acquireFrame>["surface"] | null =>
    lastSurface;
  const acquire = window.acquireFrame.bind(window);
  (window as { acquireFrame: typeof window.acquireFrame }).acquireFrame = (geometry) => {
    const frame = acquire(geometry);
    lastSurface = frame.surface;
    return frame;
  };
  const [vw, vh] = [environment.geometry.width, environment.geometry.height];

  const pointer = (type: "move" | "down" | "up", x: number, y: number, buttons = 0) => {
    const input = desktopRemoteInput();
    if (!input) throw new Error("Native desktop did not bind remote input");
    input.pointer({
      type,
      x,
      y,
      pointerId: 1,
      pointerType: "mouse",
      button: type === "move" ? 0xffff : 0, // the native host's "no button" value
      buttons,
      primary: true,
      pressure: buttons ? 0.5 : 0,
    });
  };

  const windows = () =>
    Object.fromEntries(
      [
        "text",
        "calc",
        "clock",
        "glyphs",
        "help",
        "settings-display",
        "tasks",
        "mail",
        "wrench",
        "filer",
      ].map((id) => [id, apps.appWindows(id).length]),
    );
  // Each app is awaited until its window is laid out. Wrench opens on a blank
  // project file (what its New tab's default, Blank Project, makes), so it
  // raises no New-or-Open dialog.
  const laidOut = (id: string) => () => {
    const opened = apps.appWindows(id);
    return opened.length > 0 && opened.every((w) => w.rect().width > 0 && w.rect().height > 0);
  };
  if (!skip.has("wrench")) {
    const files = await import("../../sdk/system/files.ts");
    const model = await import("../../sdk/wren/runtime/project-model.ts");
    const { agentOpen } = await import("../e2e/agent-open.ts");
    const path = "/Home/Documents/Wrench/Output Damage Baseline.wrench";
    if (!(await files.stat("/Home/Documents/Wrench"))) await files.mkdir("/Home/Documents/Wrench");
    await files.write(path, {
      type: "wrench",
      creator: "wrench",
      body: model.serializeProject(model.emptyProject()),
    });
    await within(agentOpen({ file: path, with: "wrench" }), 60000, "opening Wrench");
    await waitFor("Wrench's window", laidOut("wrench"));
  }
  for (const id of [
    "text",
    "calc",
    "clock",
    "glyphs",
    "help",
    "settings-display",
    "tasks",
    "mail",
    "filer",
  ])
    if (!skip.has(id)) {
      await within(apps.openApp(id), 60000, `opening ${id}`);
      await waitFor(`${id}'s window`, laidOut(id));
    }
  // Let the opened windows present: ten more frames, or a second if the
  // desktop goes idle first.
  {
    const submitted = window.poll().submitted;
    const deadline = Date.now() + 1000;
    await waitFor(
      "the opened windows' frames",
      () => window.poll().submitted >= submitted + 10 || Date.now() > deadline,
    );
  }
  const filerWindows = apps.appWindows("filer");
  const filer = requiredFixtureValue(
    filerWindows[filerWindows.length - 1],
    "Expected fixture value: filerWindows[filerWindows.length - 1]",
  ).rect();

  const frames: {
    start: number;
    interval?: number;
    duration: number;
    outcome: string;
    damage?: { rects: number; fraction: number; bufferAge: number };
    compose?: number;
    present?: number;
    acquire?: number;
    pictures: Readonly<Record<string, number>>;
  }[] = [];
  skiaFrameProfiler.subscribe((frame) => {
    frames.push({
      start: frame.start,
      interval: frame.interval,
      duration: frame.duration,
      outcome: frame.outcome,
      ...(frame.damage ? { damage: { ...frame.damage } } : {}),
      compose: frame.phases.compose?.duration,
      present: frame.phases.present?.duration,
      acquire: frame.phases.acquire?.duration,
      pictures: frame.pictures,
    });
  });
  skiaFrameProfiler.enabled = true;

  const percentile = (values: (number | undefined)[], q: number) => {
    const v = values
      .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
      .sort((a, b) => a - b);
    return v.length
      ? requiredFixtureValue(
          v[Math.min(v.length - 1, Math.floor(q * v.length))],
          "Expected fixture value: v[Math.min(v.length - 1, Math.floor(q * v.length))]",
        )
      : null;
  };
  const round = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);
  const stat = (values: (number | undefined)[]) => ({
    p50: round(percentile(values, 0.5)),
    p95: round(percentile(values, 0.95)),
  });
  const sweep = async (points: (t: number) => [number, number], buttons = 0) => {
    const began = performance.now();
    while (performance.now() - began < loadMs) {
      const [x, y] = points((performance.now() - began) / 1000);
      pointer("move", fractional ? x : Math.round(x), fractional ? y : Math.round(y), buttons);
      await sleep(16);
    }
  };
  // How the window effects' damage went while they ran (Task 10): each
  // `outputDamage()` read while a run or wobble was active, bounded or full.
  const effectsDamage = { bounded: 0, full: 0 };
  {
    const { SkiaWindowEffects } =
      await import("../../sdk/platform/renderer/skia-window-effects.ts");
    // This benchmark hook forwards the exact original receiver for its process lifetime.
    // oxlint-disable-next-line typescript/unbound-method
    const read = SkiaWindowEffects.prototype.outputDamage;
    SkiaWindowEffects.prototype.outputDamage = function (
      this: InstanceType<typeof SkiaWindowEffects>,
    ) {
      const result = read.call(this);
      if (this.animating) effectsDamage[result.kind === "full" ? "full" : "bounded"]++;
      return result;
    };
  }
  const record = async (name: string, drive: () => Promise<void>) => {
    const stateBefore = yorenet.networkState.get();
    flashes.length = 0;
    drainTrace();
    traced.length = 0;
    const drain = setInterval(drainTrace, 500);
    frames.length = 0;
    gpu.length = 0;
    gpuFrames.length = 0;
    paintTraceGlobal()?.reset();
    Object.assign(damage, { checks: 0, differs: 0, kinds: {}, first: [] });
    Object.assign(outputDamage, { mismatches: 0, overflows: 0, first: [] });
    Object.assign(effectsDamage, { bounded: 0, full: 0 });
    drainDamage();
    damageFrames.length = 0;
    const damageDrain = setInterval(drainDamage, 250);
    const skippedBefore = window.poll().skippedPresents ?? 0;
    const began = performance.now();
    await drive();
    await sleep(800);
    clearInterval(drain);
    clearInterval(damageDrain);
    drainDamage();
    drainTrace();
    const causeKinds: Record<string, number> = {};
    for (const f of traced) {
      const kinds = new Set(f.causes.map((c) => c.replace(/\{.*$/, "").trim()));
      if (!kinds.size) kinds.add("(no cause)");
      for (const k of kinds) causeKinds[k] = (causeKinds[k] ?? 0) + 1;
    }
    const wall = performance.now() - began;
    const traceGlobal = paintTrace ? paintTraceGlobal() : undefined;
    const trace = traceGlobal?.dump();
    const moving = traceGlobal ? movingWindows(traceGlobal) : undefined;
    const captured = frames.slice();
    const gpuCaptured = gpu.slice();
    const gpuFramesCaptured = gpuFrames.slice();
    const noted = captured.filter((f) => f.damage);
    return {
      name,
      wallMs: Math.round(performance.now() - began),
      frames: captured.length,
      presented: captured.filter((f) => f.outcome === "presented").length,
      effectsDamage: { ...effectsDamage },
      // What each frame presented (the profiler's damage note).
      damage: {
        noted: noted.length,
        age1: noted.filter(
          (f) => requiredFixtureValue(f.damage, "Expected fixture value: f.damage").bufferAge === 1,
        ).length,
        full: noted.filter(
          (f) => requiredFixtureValue(f.damage, "Expected fixture value: f.damage").fraction >= 1,
        ).length,
        empty: noted.filter(
          (f) => requiredFixtureValue(f.damage, "Expected fixture value: f.damage").rects === 0,
        ).length,
        meanFraction: round(
          noted.reduce(
            (n, f) =>
              n + requiredFixtureValue(f.damage, "Expected fixture value: f.damage").fraction,
            0,
          ) / Math.max(1, noted.length),
        ),
      },
      skippedPresents: (window.poll().skippedPresents ?? 0) - skippedBefore,
      gpuBusyMsPerSecond: round(
        gpuFramesCaptured.reduce((n, g) => n + g.busyMs, 0) / (wall / 1000),
      ),
      interval: stat(captured.map((f) => f.interval)),
      duration: stat(captured.map((f) => f.duration)),
      compose: stat(captured.map((f) => f.compose)),
      present: stat(captured.map((f) => f.present)),
      gpuLatencyMs: stat(gpuCaptured.map((g) => g.gpuLatencyMs)),
      gpuSamples: gpuCaptured.length,
      gpuBusyMs: stat(gpuFramesCaptured.map((g) => g.busyMs)),
      gpuFrameMs: stat(gpuFramesCaptured.map((g) => g.frameMs)),
      gpuIdleGapMs: stat(gpuFramesCaptured.map((g) => g.idleGapMs)),
      gpuTailMs: stat(gpuFramesCaptured.map((g) => g.tailMs)),
      gpuBuffers: stat(gpuFramesCaptured.map((g) => g.buffers)),
      gpuTimedFrames: gpuFramesCaptured.length,
      // Every frame flushes at least a clear, so a frame with no Skia buffer
      // means a span arrived after its present handler: busy undercounted.
      gpuZeroBufferFrames: gpuFramesCaptured.filter((g) => g.buffers === 0).length,
      // Spans that completed after their frame was measured, counted in a later frame.
      gpuLateSpans: gpuFramesCaptured.reduce((n, g) => n + g.lateSpans, 0),
      // Window and display-list pictures per frame, by outcome (recorded
      // every frame means the picture budget is thrashing).
      pictures: Object.fromEntries(
        Object.entries(
          captured.reduce<Record<string, number>>((total, f) => {
            for (const [outcome, n] of Object.entries(f.pictures))
              total[outcome] = (total[outcome] ?? 0) + n;
            return total;
          }, {}),
        ).map(([outcome, n]) => [
          outcome,
          Math.round((n / Math.max(1, captured.length)) * 100) / 100,
        ]),
      ),
      trayFlashes: {
        stateBefore,
        stateAfter: yorenet.networkState.get(),
        count: flashes.length,
        topics: flashes.reduce<Record<string, number>>(
          (t, x) => ({ ...t, [x.topic]: (t[x.topic] ?? 0) + 1 }),
          {},
        ),
      },
      ...(trace
        ? {
            paintTrace: trace,
            moving,
            frameCauses: {
              frames: traced.length,
              causeKinds,
              causeKindsPer5s: Object.fromEntries(
                Object.entries(causeKinds).map(([k, n]) => [k, round((n * 5000) / wall)]),
              ),
            },
          }
        : {}),
      ...(damageVerify
        ? {
            damageVerify: structuredClone(damage),
            outputDamage: {
              frames: damageFrames.length,
              age1: damageFrames.filter((f) => f.age === 1).length,
              full: damageFrames.filter((f) => f.full).length,
              partial: damageFrames.filter((f) => !f.full && !f.empty).length,
              empty: damageFrames.filter((f) => f.empty).length,
              verifiedMatch: damageFrames.filter((f) => f.verified === "match").length,
              verifiedMismatch: damageFrames.filter((f) => f.verified === "mismatch").length,
              occludedFrames: damageFrames.filter((f) => f.occluded > 0).length,
              // Why age-1 frames went full, by reason.
              fullBecause: damageFrames.reduce<Record<string, number>>((t, f) => {
                if (f.fullBecause) t[f.fullBecause] = (t[f.fullBecause] ?? 0) + 1;
                return t;
              }, {}),
              mismatchWarnings: outputDamage.mismatches,
              overflowWarnings: outputDamage.overflows,
              first: outputDamage.first.slice(),
            },
          }
        : {}),
    };
  };

  const results = [];
  if (loads.has("hover"))
    results.push(
      await record("hover filer tree", () =>
        sweep((t) => [
          filer.left + 70 + 40 * Math.sin(t * 1.3),
          filer.top + 90 + 100 * (0.5 + 0.5 * Math.sin(t * 2.1)),
        ]),
      ),
    );
  pointer("move", vw - 40, vh - 140);
  await sleep(1500);
  if (loads.has("idle"))
    results.push(
      await record("idle", async () => {
        const timer =
          flashMs > 0
            ? setInterval(() => {
                bus.emit("yore.network.activity", "rx");
              }, flashMs)
            : 0;
        await sleep(idleMs);
        if (timer) clearInterval(timer);
      }),
    );
  const gx = filer.left + filer.width / 2 - 120,
    gy = filer.top + 11;
  if (loads.has("drag")) {
    pointer("move", gx, gy);
    pointer("down", gx, gy, 1);
    results.push(
      await record("drag window", () =>
        sweep((t) => [gx + 220 * Math.sin(t * 1.7), gy + 120 * (0.5 + 0.5 * Math.sin(t * 1.1))], 1),
      ),
    );
    pointer("up", gx, gy, 0);
  }
  const windowsApi = await import("../../sdk/system/windows.ts");
  if (loads.has("minimize"))
    results.push(
      await record("genie minimize filer", async () => {
        const began = performance.now();
        while (performance.now() - began < loadMs) {
          const win = requiredFixtureValue(
            apps.appWindows("filer").at(-1),
            'Expected fixture value: apps.appWindows("filer").at(-1)',
          );
          windowsApi.minimizeWindow(win);
          await sleep(900);
          windowsApi.restoreWindow(win);
          await sleep(900);
        }
      }),
    );
  if (loads.has("maximize"))
    results.push(
      await record("maximize and restore filer", async () => {
        const began = performance.now();
        while (performance.now() - began < loadMs) {
          windowsApi.toggleMaximize(
            requiredFixtureValue(
              apps.appWindows("filer").at(-1),
              'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
            ),
          );
          await sleep(900);
          windowsApi.toggleMaximize(
            requiredFixtureValue(
              apps.appWindows("filer").at(-1),
              'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
            ),
          );
          await sleep(900);
        }
      }),
    );
  if (loads.has("sheet")) {
    const { alertDialog } = await import("../../sdk/system/dialog.ts");
    results.push(
      await record("sheet on filer", async () => {
        const began = performance.now();
        while (performance.now() - began < loadMs) {
          const control = new AbortController();
          void alertDialog("A sheet", {
            parent: requiredFixtureValue(
              apps.appWindows("filer").at(-1),
              'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
            ),
            signal: control.signal,
          });
          await sleep(1200);
          control.abort();
          await sleep(1200);
        }
      }),
    );
  }
  // Wobble: drag the Filer titlebar with wobbly windows on, letting go and
  // grabbing again so the settle frames are in the load too.
  if (loads.has("wobble")) {
    const { storageHost } = await import("../../sdk/platform/storage-host.ts");
    storageHost().local.set("yore.fx.wobbly", "1");
    results.push(
      await record("wobble drag", async () => {
        const began = performance.now();
        while (performance.now() - began < loadMs) {
          pointer("move", gx, gy);
          pointer("down", gx, gy, 1);
          const grabbed = performance.now();
          while (performance.now() - grabbed < 900) {
            const t = (performance.now() - grabbed) / 1000;
            pointer(
              "move",
              Math.round(gx + 200 * Math.sin(t * 5)),
              Math.round(gy + 90 * (0.5 + 0.5 * Math.sin(t * 3))),
              1,
            );
            await sleep(16);
          }
          pointer("up", gx, gy, 0);
          await sleep(900);
        }
      }),
    );
    storageHost().local.delete("yore.fx.wobbly");
  }
  if (loads.has("theme")) {
    const { storageHost } = await import("../../sdk/platform/storage-host.ts");
    results.push(
      await record("theme dark then light", async () => {
        storageHost().local.set("yore.colorScheme", "dark");
        await sleep(1500);
        storageHost().local.set("yore.colorScheme", "light");
        await sleep(1500);
      }),
    );
  }
  if (loads.has("resize"))
    results.push(
      await record("resize window", async () => {
        window.resize(900, 640);
        await sleep(1500);
        window.resize(vw, vh);
        await sleep(1500);
      }),
    );
  if (loads.has("cube")) {
    const desktops = await import("../../sdk/system/desktops.ts");
    results.push(
      await record("desktop cube", async () => {
        const began = performance.now();
        while (performance.now() - began < loadMs) {
          desktops.nextDesktop();
          await sleep(1200);
          desktops.prevDesktop();
          await sleep(1200);
        }
      }),
    );
  }
  // Opaque regions (Task 12): as the browser baseline's `occlude` and
  // `covered` loads.
  if (loads.has("occlude"))
    results.push(
      await record("occlude: focus, maximize over the clock, close the top", async () => {
        const mail = apps.appWindows("mail").at(-1);
        const clock = apps.appWindows("clock").at(-1);
        const f = requiredFixtureValue(
          apps.appWindows("filer").at(-1),
          'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
        );
        for (let i = 0; i < 3; i++) {
          mail?.activate();
          await sleep(700);
          f.activate();
          await sleep(700);
        }
        clock?.activate();
        await sleep(600);
        f.activate();
        await sleep(600);
        windowsApi.toggleMaximize(f);
        await sleep(4000);
        windowsApi.toggleMaximize(f);
        await sleep(4000);
        const calc = apps.appWindows("calc").at(-1);
        calc?.activate();
        await sleep(600);
        if (calc) await Promise.all([windowsApi.closeWindow(calc), sleep(1500)]);
        else await sleep(1500);
      }),
    );
  if (loads.has("covered")) {
    requiredFixtureValue(
      apps.appWindows("filer").at(-1),
      'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
    ).activate();
    await sleep(600);
    windowsApi.toggleMaximize(
      requiredFixtureValue(
        apps.appWindows("filer").at(-1),
        'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
      ),
    );
    await sleep(2000);
    results.push(await record("filer maximized over the rest", () => sleep(loadMs)));
    windowsApi.toggleMaximize(
      requiredFixtureValue(
        apps.appWindows("filer").at(-1),
        'Expected benchmark fixture: apps.appWindows("filer").at(-1)',
      ),
    );
    await sleep(1500);
  }
  if (loads.has("close"))
    results.push(
      await record("close calc, then tasks", async () => {
        for (const id of ["calc", "tasks"]) {
          const win = apps.appWindows(id).at(-1);
          if (win) await windowsApi.closeWindow(win);
          await sleep(1500);
        }
      }),
    );
  const after = requiredFixtureValue(
    apps.appWindows("filer").at(-1),
    'Expected fixture value: apps.appWindows("filer").at(-1)',
  ).rect();
  if (screenshotPath) {
    pointer("move", vw - 40, vh - 140);
    await sleep(1500);
    await writeFile(screenshotPath, desktop.renderer.screenshot());
  }
  let pixels: unknown;
  if (pixelCheck) {
    const pictures = (globalThis as { yoreSkiaPictures?: { enabled(on: boolean): void } })
      .yoreSkiaPictures;
    if (!pictures) throw new Error("--pixel-check needs yoreSkiaPictures (yore.skia.pictureDebug)");
    pointer("move", vw - 40, vh - 140);
    await sleep(1500);
    const shot = () => sessionDesktop.renderer.screenshotPixels();
    // Window frames (desktop coordinates, grown by a shadow margin): a
    // difference outside all of them is a display-list root's (desktop,
    // icon surface, taskbar, vignette); inside, it may be a window raster's.
    const frames = Object.keys(windows()).flatMap((id) => apps.appWindows(id).map((w) => w.rect()));
    const scale = environment.scale;
    const inWindow = (x: number, y: number) =>
      frames.some(
        (r) =>
          x >= r.left - 24 &&
          x < r.left + r.width + 24 &&
          y >= r.top - 24 &&
          y < r.top + r.height + 24,
      );
    const compare = (a: { width: number; height: number; data: Uint8Array }, b: typeof a) => {
      const tally = () => ({
        differ: 0,
        maximum: 0,
        left: a.width,
        top: a.height,
        right: 0,
        bottom: 0,
      });
      const all = tally(),
        outside = tally();
      for (let i = 0; i < a.data.length; i += 4) {
        let delta = 0;
        for (let c = 0; c < 4; c++)
          delta = Math.max(
            delta,
            Math.abs(
              requiredFixtureValue(a.data[i + c], "Expected fixture value: a.data[i + c]") -
                requiredFixtureValue(b.data[i + c], "Expected fixture value: b.data[i + c]"),
            ),
          );
        if (!delta) continue;
        const x = (i / 4) % a.width,
          y = Math.floor(i / 4 / a.width);
        for (const t of inWindow(x / scale, y / scale) ? [all] : [all, outside]) {
          t.differ++;
          t.maximum = Math.max(t.maximum, delta);
          t.left = Math.min(t.left, x);
          t.top = Math.min(t.top, y);
          t.right = Math.max(t.right, x + 1);
          t.bottom = Math.max(t.bottom, y + 1);
        }
      }
      // Device pixels; divide by the scale for desktop coordinates.
      const summary = ({
        differ,
        maximum,
        left,
        top,
        right,
        bottom,
      }: ReturnType<typeof tally>) => ({
        differ,
        maximum,
        bounds: differ ? { left, top, right, bottom } : null,
      });
      return { ...summary(all), outsideWindows: summary(outside) };
    };
    // The present check (output damage). The texture is read between frames:
    // what the last present copied to the screen. Then the same state drawn
    // in full (the kill switch) and diffed; then once more with damage on,
    // as a control (a frame at age 1 with nothing changed). Last, a mark is
    // painted onto the texture: a frame with damage on keeps it (the read
    // sees kept pixels), and a full frame clears it.
    const readTexture = () => {
      if (!environment.outputTexture || !lastSurface) return null;
      const surface = lastSurface;
      const width = surface.width(),
        height = surface.height();
      const data = surface.getCanvas().readPixels(0, 0, {
        width,
        height,
        colorType: sessionDesktop.renderer.native.kit.ColorType.RGBA_8888,
        alphaType: sessionDesktop.renderer.native.kit.AlphaType.Unpremul,
        colorSpace: sessionDesktop.renderer.native.kit.ColorSpace.SRGB,
      });
      if (!(data instanceof Uint8Array))
        throw new TypeError("Native output readback is not RGBA bytes");
      return { width, height, data };
    };
    const fullShot = () => {
      process.env.YORE_SKIA_OUTPUT_DAMAGE = "0";
      try {
        return shot();
      } finally {
        delete process.env.YORE_SKIA_OUTPUT_DAMAGE;
      }
    };
    let presentCheck: unknown = { skipped: "the output texture is off" };
    const shown = readTexture();
    if (shown) {
      const full = fullShot();
      const partialAgain = shot();
      const kit = sessionDesktop.renderer.native.kit;
      const paint = new kit.Paint();
      paint.setColor(kit.Color(255, 0, 255));
      requiredFixtureValue(readLastSurface(), "Native output surface missing")
        .getCanvas()
        .drawRect(kit.XYWHRect(4, 4, 6, 6), paint);
      requiredFixtureValue(readLastSurface(), "Native output surface missing").flush();
      paint.delete();
      const marked = shot();
      const cleared = fullShot();
      presentCheck = {
        shownVsFull: compare(shown, full),
        partialVsFull: compare(partialAgain, full),
        mark: { markedVsFull: compare(marked, full), clearedVsFull: compare(cleared, full) },
      };
    }
    // The control: two adjacent cached frames. Whatever moves between two
    // screenshots (an animation, the clock) differs there too.
    const control = shot();
    paintTraceGlobal()?.reset();
    const cached = shot();
    const cachedTrace = paintTrace ? paintTraceGlobal()?.dump() : undefined;
    pictures.enabled(false);
    paintTraceGlobal()?.reset();
    const direct = shot();
    const directTrace = paintTrace ? paintTraceGlobal()?.dump() : undefined;
    pictures.enabled(true);
    shot(); // re-records every root
    paintTraceGlobal()?.reset();
    const again = shot();
    pixels = {
      presentCheck,
      size: { width: cached.width, height: cached.height },
      control: compare(control, cached),
      cachedVsDirect: compare(cached, direct),
      againVsDirect: compare(again, direct),
      cachedVsAgain: compare(cached, again),
      ...(cachedTrace ? { cachedTrace, directTrace } : {}),
    };
  }
  const summary = {
    environment,
    filer,
    filerAfterDrag: { left: after.left, top: after.top },
    windows: windows(),
    loadMs,
    results,
    ...(pixels ? { pixels } : {}),
  };
  if (out) await writeFile(out, JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(summary, null, 1));
} finally {
  if (desktop) {
    await desktop.dispose().catch(console.error);
    await desktop.closed.catch(() => {});
  }
  await rm(profile, { recursive: true, force: true });
}
process.exit(0);
