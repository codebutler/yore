import { afterEach, expect, test } from "bun:test";
import { Box, Canvas, Text, type Menu } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { providePainterWorkers } from "../../sdk/gui/internal/painter-workers.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import type { DrawingThread } from "../../sdk/platform/drawing/thread.ts";
import {
  MilkdropUnavailableError,
  type MilkdropOptions,
  type MilkdropSession,
} from "../../sdk/lib/milkdrop.ts";
import { createAmpDriver, type AmpDriverCallbacks } from "./amp-window.ts";
import { createAmpStore } from "./store.ts";
import { AUTO_ADVANCE_MS } from "./milkdrop-playlist.ts";

const callbacks = (over: Partial<AmpDriverCallbacks> = {}): AmpDriverCallbacks => ({
  onSeek() {},
  onPlayTrack() {},
  onReorder() {},
  onBackendMenu() {},
  onMuteToggle() {},
  ...over,
});

test("now-playing marquee clips overflowing track text to its host", () => {
  const driver = createAmpDriver(createAmpStore(), callbacks());
  const host = new Box();

  driver.attachNowPlaying(host);

  expect(host.state.layout).toMatchObject({
    overflowX: "hidden",
    overflowY: "hidden",
  });
  driver.teardown();
});

// ── MilkDrop ────────────────────────────────────────────────────────────────

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function fakePainterThread(): DrawingThread {
  return {
    attach: () => 1,
    resize() {},
    picture() {},
    appearance() {},
    detach() {},
  };
}

/** A MilkdropSession that records what the driver asks of it. */
function fakeSession(count = 5) {
  const log: string[] = [];
  const loaded = new Set<(index: number) => void>();
  const failed = new Set<(index: number, reason: string) => void>();
  const errors = new Set<(error: Error) => void>();
  let disposed = false;
  const session: MilkdropSession = {
    presets: Array.from({ length: count }, (_, i) => ({ name: `preset-${i}`, folder: "Pack" })),
    load: (index, transition) => void log.push(`load ${index} ${transition}`),
    pushAudio: (wave, dt) =>
      void log.push(`audio ${wave === null ? "null" : wave.length} ${dt > 0 ? "dt" : "0"}`),
    resize: (w, h) => void log.push(`resize ${w}x${h}`),
    onPresetLoaded: (fn) => void loaded.add(fn),
    onPresetFailed: (fn) => void failed.add(fn),
    onError: (fn) => void errors.add(fn),
    dispose: async () => {
      disposed = true;
      log.push("dispose");
    },
  };
  return {
    session,
    log,
    get disposed() {
      return disposed;
    },
    presetLoaded: (index: number) => loaded.forEach((fn) => fn(index)),
    presetFailed: (index: number) => failed.forEach((fn) => fn(index, "bad shader")),
  };
}

interface Harness {
  readonly driver: ReturnType<typeof createAmpDriver>;
  readonly store: ReturnType<typeof createAmpStore>;
  readonly host: Box;
  readonly starts: { canvas: Canvas; options: MilkdropOptions }[];
  readonly menus: Menu[];
  readonly backendMenus: number;
  readonly recording: ReturnType<typeof recordingEnvironment>;
  /** Display frames requested of the scheduler so far. */
  readonly frameRequests: number;
  /** Run the scheduler `ms` forward (timers, then one display frame). */
  frame(ms?: number): void;
  click(): void;
  rightClick(): void;
  canvases(): Canvas[];
  texts(): Text[];
}

function harness(
  start: (canvas: Canvas, options: MilkdropOptions) => Promise<MilkdropSession>,
  storage = new Map<string, string>(),
): Harness {
  cleanups.push(bindTestStorage(storage));
  const recording = recordingEnvironment();
  const uninstall = installDesktopEnvironment(recording.environment);
  cleanups.push(() => {
    uninstall();
    recording.environment.dispose();
  });
  providePainterWorkers(() => ({
    thread: fakePainterThread(),
    post() {},
    onMessage: () => () => {},
    onError: () => () => {},
    terminate() {},
  }));
  cleanups.push(() => providePainterWorkers(null));

  let frameRequests = 0;
  const requestFrame = recording.scheduler.frame.bind(recording.scheduler);
  recording.scheduler.frame = (callback) => {
    frameRequests++;
    return requestFrame(callback);
  };

  const store = createAmpStore();
  const starts: Harness["starts"] = [];
  const menus: Menu[] = [];
  let backendMenus = 0;
  const driver = createAmpDriver(store, callbacks({ onBackendMenu: () => void backendMenus++ }), {
    startSession: (canvas, options) => {
      starts.push({ canvas, options });
      return start(canvas, options);
    },
    openMenu: (_x, _y, menu) => void menus.push(menu),
    random: () => 0.5,
  });
  const host = new Box();
  recording.environment.mount(host);
  driver.attachViz(host);
  cleanups.push(() => driver.teardown());

  const all = (): WidgetNode[] => {
    const out: WidgetNode[] = [];
    const walk = (node: WidgetNode) => {
      out.push(node);
      node.childNodes.forEach(walk);
    };
    walk(host);
    return out;
  };
  const canvases = () => all().filter((n): n is Canvas => n instanceof Canvas);
  const visibleCanvas = () => canvases().find((c) => !c.isHidden())!;
  return {
    driver,
    store,
    host,
    starts,
    menus,
    get backendMenus() {
      return backendMenus;
    },
    recording,
    get frameRequests() {
      return frameRequests;
    },
    frame: (ms = 16) => recording.scheduler.advance(ms),
    click: () =>
      recording.renderer.emit({
        type: "press",
        id: visibleCanvas().id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    rightClick: () => {
      // onRightClick measures the host first.
      recording.renderer.commandResults.push({
        type: "rect",
        rect: { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 },
      });
      recording.renderer.emit({
        type: "context-press",
        id: host.id,
        clientX: 10,
        clientY: 10,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
    },
    canvases,
    texts: () => all().filter((n): n is Text => n instanceof Text),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Click from wave (the start) to milkdrop. */
function toMilkdrop(h: Harness): void {
  h.click(); // circle
  h.click(); // bars
  h.click(); // milkdrop
}

test("cycle reaches milkdrop then wave", () => {
  const h = harness(() => new Promise(() => {}));
  expect(h.store.vizMode.get()).toBe("wave");
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    h.click();
    seen.push(h.store.vizMode.get());
  }
  expect(seen).toEqual(["circle", "bars", "milkdrop", "wave"]);
});

test("milkdrop starts the session once", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  expect(h.starts).toHaveLength(1);
  // The GL canvas is fresh and is the one shown; the painter canvas hides.
  const shown = h.canvases().filter((c) => !c.isHidden());
  expect(shown).toHaveLength(1);
  expect(h.starts[0]!.canvas).toBe(shown[0]!);
  expect(h.texts().some((t) => !t.isHidden() && t.getText() === "Loading MilkDrop…")).toBe(true);
  await settle();
  h.frame();
  h.frame();
  expect(h.starts).toHaveLength(1);
  // The playlist's first preset loads at once.
  expect(fake.log.filter((l) => l.startsWith("load"))).toHaveLength(1);
  expect(h.texts().some((t) => !t.isHidden() && t.getText() === "Loading MilkDrop…")).toBe(false);
});

test("pause keeps feeding silence in milkdrop", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  await settle();
  h.driver.startViz();
  h.frame();
  h.driver.pauseViz();
  fake.log.length = 0;
  h.frame();
  h.frame();
  expect(fake.log.filter((l) => l.startsWith("audio"))).toEqual(["audio null dt", "audio null dt"]);
  h.driver.stopViz();
  fake.log.length = 0;
  h.frame();
  expect(fake.log.filter((l) => l.startsWith("audio"))).toEqual(["audio null dt"]);
});

test("auto-advance loads the next preset softly", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  await settle();
  h.frame();
  fake.log.length = 0;
  h.frame(AUTO_ADVANCE_MS);
  expect(fake.log.filter((l) => l.startsWith("load"))).toHaveLength(1);
  expect(fake.log.find((l) => l.startsWith("load"))).toEndWith("soft");
});

test("leaving milkdrop disposes the session", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  await settle();
  const gl = h.starts[0]!.canvas;
  h.click(); // wave
  expect(h.store.vizMode.get()).toBe("wave");
  expect(fake.disposed).toBe(true);
  expect(gl.lifecycle).toBe("disposed");
  // Re-entering starts a fresh session on a fresh canvas.
  toMilkdrop(h);
  expect(h.starts).toHaveLength(2);
  expect(h.starts[1]!.canvas).not.toBe(gl);
});

test("leaving while still loading aborts the start", async () => {
  const h = harness(
    (_canvas, options) =>
      new Promise((_, reject) =>
        options.signal.addEventListener("abort", () =>
          reject(new DOMException("closed", "AbortError")),
        ),
      ),
  );
  toMilkdrop(h);
  h.click(); // wave
  expect(h.starts[0]!.options.signal.aborted).toBe(true);
  await settle();
  expect(h.texts().some((t) => !t.isHidden() && t.getText().startsWith("MilkDrop"))).toBe(false);
});

test("unavailable shows the message", async () => {
  const h = harness(async () => {
    throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
  });
  toMilkdrop(h);
  await settle();
  const shown = h.texts().filter((t) => !t.isHidden());
  expect(shown.map((t) => t.getText())).toContain("MilkDrop is unavailable: MilkDrop needs WebGL2");
  // No canvas at all: the panel shows the message over its own background.
  expect(h.canvases().filter((c) => !c.isHidden())).toHaveLength(0);
});

test("stored preset restored by name", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session, new Map([["yore-amp-milkdrop-preset", "preset-3"]]));
  toMilkdrop(h);
  await settle();
  expect(fake.log.find((l) => l.startsWith("load"))).toStartWith("load 3 ");
  fake.presetLoaded(4);
  expect(h.store.milkdropPreset.get()).toBe("preset-4");
  const label = h.texts().find((t) => !t.isHidden() && t.getText() === "preset-4");
  expect(label).toBeDefined();
  h.frame(2600);
  expect(label!.isHidden()).toBe(true);
});

test("a failed preset is skipped", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  await settle();
  const first = Number(fake.log.find((l) => l.startsWith("load"))!.split(" ")[1]);
  fake.log.length = 0;
  fake.presetFailed(first);
  expect(fake.log).toHaveLength(1);
  expect(fake.log[0]).toEndWith(" soft");
  expect(fake.log[0]).not.toStartWith(`load ${first} `);
  // A failure of a preset no longer asked for leaves the one showing alone.
  fake.log.length = 0;
  fake.presetFailed(first);
  expect(fake.log).toHaveLength(0);
});

test("keys act only in milkdrop mode", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  expect(h.driver.milkdropKey(" ")).toBe(false);
  toMilkdrop(h);
  await settle();
  fake.log.length = 0;
  expect(h.driver.milkdropKey(" ")).toBe(true);
  expect(h.driver.milkdropKey("h")).toBe(true);
  expect(fake.log).toEqual([expect.stringMatching(/soft$/), expect.stringMatching(/hard$/)]);
  expect(h.driver.milkdropKey("Backspace")).toBe(true);
  expect(fake.log).toHaveLength(3);
  expect(h.driver.milkdropKey("r")).toBe(true);
  expect(h.store.milkdropShuffle.get()).toBe(false);
  expect(h.driver.milkdropKey("ScrollLock")).toBe(true);
  expect(h.store.milkdropLocked.get()).toBe(true);
  expect(h.driver.milkdropKey("x")).toBe(false);
});

test("right-click in milkdrop opens the preset menu", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  h.rightClick();
  expect(h.backendMenus).toBe(1);
  expect(h.menus).toHaveLength(0);
  toMilkdrop(h);
  await settle();
  h.rightClick();
  expect(h.backendMenus).toBe(1);
  const rows = h.menus[0]!.items();
  expect(rows.map((r) => (r.isSeparator() ? "-" : r.getText()))).toEqual([
    "Next Preset",
    "Previous Preset",
    "Hard Cut",
    "-",
    "Shuffle Presets",
    "Lock Preset",
    "-",
    "Choose Preset…",
  ]);
  expect(rows.map((r) => r.getShortcutHint())).toEqual([
    "Space",
    "Backspace",
    "H",
    null,
    "R",
    "Scroll Lock",
    null,
    "L",
  ]);
  expect(rows[4]!.isChecked()).toBe(true);
  expect(rows[5]!.isChecked()).toBe(false);
});

test("the frame loop rests while milkdrop has no session", async () => {
  // Still loading: nothing to draw yet.
  const loading = harness(() => new Promise(() => {}));
  toMilkdrop(loading);
  loading.frame();
  loading.frame();
  const whileLoading = loading.frameRequests;
  loading.frame();
  loading.frame();
  expect(loading.frameRequests).toBe(whileLoading);
});

test("the frame loop rests once milkdrop is unavailable", async () => {
  const h = harness(async () => {
    throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
  });
  toMilkdrop(h);
  await settle();
  h.frame();
  h.frame();
  const settled = h.frameRequests;
  h.frame();
  h.frame();
  expect(h.frameRequests).toBe(settled);
});

test("the frame loop runs while a milkdrop session does", async () => {
  const fake = fakeSession();
  const h = harness(async () => fake.session);
  toMilkdrop(h);
  await settle();
  fake.log.length = 0;
  h.frame();
  h.frame();
  expect(fake.log.filter((l) => l.startsWith("audio"))).toHaveLength(2);
});

test("auto-advance keeps one clock when frame time has its own epoch", async () => {
  for (const offset of [1e9, -1e9]) {
    const fake = fakeSession();
    const h = harness(async () => fake.session);
    // A host whose frame timestamps share no epoch with now().
    const deliver = h.recording.scheduler.frame.bind(h.recording.scheduler);
    h.recording.scheduler.frame = (callback) => deliver((time) => callback(time + offset));
    toMilkdrop(h);
    await settle();
    h.frame();
    fake.log.length = 0;
    h.frame(AUTO_ADVANCE_MS - 100);
    expect(fake.log.filter((l) => l.startsWith("load"))).toHaveLength(0);
    h.frame(100);
    expect(fake.log.filter((l) => l.startsWith("load"))).toEqual([expect.stringMatching(/soft$/)]);
    for (const fn of cleanups.splice(0).reverse()) fn();
  }
});
