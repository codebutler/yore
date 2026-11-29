import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { Box, Canvas, Overlay, Text, type Menu } from "../../sdk/gui/toolkit.ts";
import type { RenderSnapshot, WidgetNode } from "../../sdk/gui/widget-kernel.ts";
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
import { AUTO_ADVANCE_MS, DOUBLE_CLICK_MS } from "./milkdrop-playlist.ts";

const callbacks = (over: Partial<AmpDriverCallbacks> = {}): AmpDriverCallbacks => ({
  onSeek() {},
  onPlayTrack() {},
  onReorder() {},
  onBackendMenu() {},
  onMuteToggle() {},
  ...over,
});

test("now-playing marquee clips overflowing track text to its host", () => {
  const releaseStorage = bindTestStorage(new Map());
  try {
    const driver = createAmpDriver(createAmpStore(), callbacks());
    const host = new Box();

    driver.attachNowPlaying(host);

    expect(host.state.layout).toMatchObject({
      overflowX: "hidden",
      overflowY: "hidden",
    });
    driver.teardown();
  } finally {
    releaseStorage();
  }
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
    presets: Array.from({ length: count }, (_, i) => ({
      name: `preset-${String(i)}`,
      folder: "Pack",
    })),
    load: (index, transition) => void log.push(`load ${String(index)} ${transition}`),
    pushAudio: (wave, dt) =>
      void log.push(`audio ${String(wave === null ? "null" : wave.length)} ${dt > 0 ? "dt" : "0"}`),
    resize: (w, h) => void log.push(`resize ${String(w)}x${String(h)}`),
    suspend: (on) => void log.push(`suspend ${String(on)}`),
    onPresetLoaded: (fn) => void loaded.add(fn),
    onPresetFailed: (fn) => void failed.add(fn),
    onError: (fn) => void errors.add(fn),
    dispose: () => {
      return fixturePromise(() => {
        disposed = true;
        log.push("dispose");
      });
    },
  };
  return {
    session,
    log,
    get disposed() {
      return disposed;
    },
    presetLoaded: (index: number) => {
      loaded.forEach((fn) => {
        fn(index);
      });
    },
    presetFailed: (index: number) => {
      failed.forEach((fn) => {
        fn(index, "bad shader");
      });
    },
    error: (message: string) => {
      errors.forEach((fn) => {
        fn(new Error(message));
      });
    },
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
  /** Press the picture shown (in the panel or full screen) with this click count. */
  click(clickCount?: number, activatedWindow?: boolean): void;
  /** Press it twice, as a double click. */
  doubleClick(): void;
  /** A key pressed somewhere on the desktop. */
  key(key: string): void;
  /** Report a size for a widget, as the renderer does. */
  resize(widget: WidgetNode, width: number, height: number): void;
  /** The full-screen overlay holding the MilkDrop canvas, if one is up. */
  overlay(): Overlay | null;
  /** The MilkDrop canvas, wherever it is. */
  milkdropCanvas(): Canvas;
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
  cleanups.push(() => {
    providePainterWorkers(null);
  });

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
  cleanups.push(() => {
    driver.teardown();
  });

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
  const milkdropCanvas = () =>
    requiredFixtureValue(starts.at(-1), "apps/amp/amp-window.test.ts requires starts.at(-1)")
      .canvas;
  const overlay = (): Overlay | null => {
    let node: WidgetNode | null = starts.at(-1)?.canvas ?? null;
    while (node && !(node instanceof Overlay)) node = node.parent;
    return node;
  };
  // The picture a click lands on: full screen's canvas, or the panel's shown one.
  const target = (): Canvas =>
    overlay()
      ? milkdropCanvas()
      : requiredFixtureValue(
          canvases().find((c) => !c.isHidden()),
          "apps/amp/amp-window.test.ts requires canvases().find((c) => !c.isHidden())",
        );
  // The live recording tree a widget is mounted in (the panel's or the overlay's).
  const treeOf = (widget: WidgetNode) => {
    let root = widget;
    while (root.parent) root = root.parent;
    const live = recording.renderer.mounts.filter(
      (tree) => !recording.renderer.unmounts.includes(tree),
    );
    return live.find((tree) => tree.root.id === root.id);
  };
  const click = (clickCount = 1, activatedWindow = false): void => {
    const canvas = target();
    recording.renderer.emit(
      {
        type: "press",
        id: canvas.id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount,
        activatedWindow,
        bounds: { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      treeOf(canvas),
    );
  };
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
    frame: (ms = 16) => {
      recording.scheduler.advance(ms);
    },
    click,
    doubleClick: () => {
      click(1);
      click(2);
    },
    key: (key) =>
      void recording.keyboard.dispatch({
        kind: "down",
        key,
        code: "",
        keyCode: 0,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        stopPropagation() {},
        consume() {},
      }),
    resize: (widget, width, height) =>
      void recording.renderer.emit(
        { type: "resize", id: widget.id, width, height },
        treeOf(widget),
      ),
    overlay,
    milkdropCanvas,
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
    // A click in MilkDrop waits to learn it is not a double click.
    if (h.store.vizMode.get() === "milkdrop") h.frame(DOUBLE_CLICK_MS);
    seen.push(h.store.vizMode.get());
  }
  expect(seen).toEqual(["circle", "bars", "milkdrop", "wave"]);
});

test("milkdrop starts the session once", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  expect(h.starts).toHaveLength(1);
  // The GL canvas is fresh and is the one shown; the painter canvas hides.
  const shown = h.canvases().filter((c) => !c.isHidden());
  expect(shown).toHaveLength(1);
  expect(h.starts[0].canvas).toBe(shown[0]);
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
  const h = harness(() => fixturePromise(() => fake.session));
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
  const h = harness(() => fixturePromise(() => fake.session));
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
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const gl = h.starts[0].canvas;
  h.click(); // wave
  h.frame(DOUBLE_CLICK_MS);
  expect(h.store.vizMode.get()).toBe("wave");
  expect(fake.disposed).toBe(true);
  expect(gl.lifecycle).toBe("disposed");
  // Re-entering starts a fresh session on a fresh canvas.
  toMilkdrop(h);
  expect(h.starts).toHaveLength(2);
  expect(h.starts[1].canvas).not.toBe(gl);
});

test("leaving while still loading aborts the start", async () => {
  const h = harness(
    (_canvas, options) =>
      new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => {
          reject(new DOMException("closed", "AbortError"));
        });
      }),
  );
  toMilkdrop(h);
  h.click(); // wave
  h.frame(DOUBLE_CLICK_MS);
  expect(h.starts[0].options.signal.aborted).toBe(true);
  await settle();
  expect(h.texts().some((t) => !t.isHidden() && t.getText().startsWith("MilkDrop"))).toBe(false);
});

test("unavailable shows the message", async () => {
  const h = harness(() => {
    return fixturePromise(() => {
      throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
    });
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
  const h = harness(
    () => fixturePromise(() => fake.session),
    new Map([["yore-amp-milkdrop-preset", "preset-3"]]),
  );
  toMilkdrop(h);
  await settle();
  expect(fake.log.find((l) => l.startsWith("load"))).toStartWith("load 3 ");
  fake.presetLoaded(4);
  expect(h.store.milkdropPreset.get()).toBe("preset-4");
  const label = h.texts().find((t) => !t.isHidden() && t.getText() === "preset-4");
  expect(label).toBeDefined();
  h.frame(2600);
  expect(
    requiredFixtureValue(label, "stored preset restored by name requires label").isHidden(),
  ).toBe(true);
});

test("a failed preset is skipped", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const first = Number(
    requiredFixtureValue(
      fake.log.find((l) => l.startsWith("load")),
      '  requires fake.log.find((l) => l.startsWith("load"))',
    ).split(" ")[1],
  );
  fake.log.length = 0;
  fake.presetFailed(first);
  expect(fake.log).toHaveLength(1);
  expect(fake.log[0]).toEndWith(" soft");
  expect(fake.log[0]).not.toStartWith(`load ${String(first)} `);
  // A failure of a preset no longer asked for leaves the one showing alone.
  fake.log.length = 0;
  fake.presetFailed(first);
  expect(fake.log).toHaveLength(0);
});

test("keys act only in milkdrop mode", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  expect(h.driver.milkdropKey(" ")).toBe(false);
  toMilkdrop(h);
  await settle();
  fake.log.length = 0;
  expect(h.driver.milkdropKey(" ")).toBe(true);
  expect(h.driver.milkdropKey("h")).toBe(true);
  expect(fake.log).toEqual<unknown>([
    expect.stringMatching(/soft$/),
    expect.stringMatching(/hard$/),
  ]);
  expect(h.driver.milkdropKey("Backspace")).toBe(true);
  expect(fake.log).toHaveLength(3);
  expect(h.driver.milkdropKey("r")).toBe(true);
  expect(h.store.milkdropShuffle.get()).toBe(false);
  expect(h.driver.milkdropKey("ScrollLock")).toBe(true);
  expect(h.store.milkdropLocked.get()).toBe(true);
  expect(h.driver.milkdropKey("x")).toBe(false);
});

test("keys pass to the player once MilkDrop cannot take them", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  // Still starting: no session yet.
  expect(h.driver.milkdropKey(" ")).toBe(false);
  await settle();
  expect(h.driver.milkdropKey(" ")).toBe(true);
  // The Viz window closed: the mode stays MilkDrop, but nothing shows it.
  h.driver.setVizClosed(true);
  for (const key of [" ", "h", "Backspace", "r", "ScrollLock", "l"])
    expect(h.driver.milkdropKey(key)).toBe(false);
  expect(h.store.milkdropShuffle.get()).toBe(true);
  expect(h.store.milkdropLocked.get()).toBe(false);
});

test("an unavailable MilkDrop takes no keys", async () => {
  const h = harness(() => {
    return fixturePromise(() => {
      throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
    });
  });
  toMilkdrop(h);
  await settle();
  expect(h.driver.milkdropKey(" ")).toBe(false);
  expect(h.driver.milkdropKey("l")).toBe(false);
});

test("right-click on the Viz offers the visualizers, the current one checked", () => {
  const h = harness(() => fixturePromise(() => fakeSession().session));
  h.rightClick();
  expect(h.backendMenus).toBe(0);
  const rows = h.menus[0].items();
  expect(rows.map((r) => r.getText())).toEqual(["Wave", "Circle", "Bars", "MilkDrop"]);
  expect(rows.map((r) => r.isChecked())).toEqual([true, false, false, false]);
});

test("choosing a visualizer from the menu switches to it", async () => {
  const fake = fakeSession();
  let starts = 0;
  const h = harness(() => {
    return fixturePromise(() => {
      starts++;
      return fake.session;
    });
  });
  h.rightClick();
  h.menus[0].items()[2].click();
  expect(h.store.vizMode.get()).toBe("bars");
  h.rightClick();
  h.menus[1].items()[3].click();
  expect(h.store.vizMode.get()).toBe("milkdrop");
  await settle();
  expect(starts).toBe(1);
  h.rightClick();
  h.menus[2].items()[0].click();
  expect(h.store.vizMode.get()).toBe("wave");
  expect(fake.disposed).toBe(true);
});

test("right-click in milkdrop adds the preset options", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.rightClick();
  expect(h.backendMenus).toBe(0);
  const rows = h.menus[0].items();
  expect(rows.map((r) => (r.isSeparator() ? "-" : r.getText()))).toEqual([
    "Wave",
    "Circle",
    "Bars",
    "MilkDrop",
    "-",
    "Next Preset",
    "Previous Preset",
    "Hard Cut",
    "-",
    "Shuffle Presets",
    "Lock Preset",
    "-",
    "Choose Preset…",
  ]);
  expect(rows[3].isChecked()).toBe(true);
  expect(rows.map((r) => r.getShortcutHint())).toEqual([
    null,
    null,
    null,
    null,
    null,
    "Space",
    "Backspace",
    "H",
    null,
    "R",
    "Scroll Lock",
    null,
    "L",
  ]);
  expect(rows[9].isChecked()).toBe(true);
  expect(rows[10].isChecked()).toBe(false);
});

test("the frame loop rests while milkdrop has no session", () => {
  return fixturePromise(() => {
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
});

test("the frame loop rests once milkdrop is unavailable", async () => {
  const h = harness(() => {
    return fixturePromise(() => {
      throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
    });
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
  const h = harness(() => fixturePromise(() => fake.session));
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
    const h = harness(() => fixturePromise(() => fake.session));
    // A host whose frame timestamps share no epoch with now().
    const deliver = h.recording.scheduler.frame.bind(h.recording.scheduler);
    h.recording.scheduler.frame = (callback) =>
      deliver((time) => {
        callback(time + offset);
      });
    toMilkdrop(h);
    await settle();
    h.frame();
    fake.log.length = 0;
    h.frame(AUTO_ADVANCE_MS - 100);
    expect(fake.log.filter((l) => l.startsWith("load"))).toHaveLength(0);
    h.frame(100);
    expect(fake.log.filter((l) => l.startsWith("load"))).toEqual<unknown>([
      expect.stringMatching(/soft$/),
    ]);
    for (const fn of cleanups.splice(0).reverse()) fn();
  }
});

// ── Full screen ─────────────────────────────────────────────────────────────

/** Whether a widget sits in the Viz panel's own tree. */
function inPanel(h: Harness, widget: WidgetNode): boolean {
  return h.host.contains(widget);
}

test("single click in milkdrop cycles after the delay", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.click();
  expect(h.store.vizMode.get()).toBe("milkdrop");
  h.frame(DOUBLE_CLICK_MS - 1);
  expect(h.store.vizMode.get()).toBe("milkdrop");
  h.frame(1);
  expect(h.store.vizMode.get()).toBe("wave");
});

test("other modes keep the instant click", () => {
  const h = harness(() => new Promise(() => {}));
  h.click();
  expect(h.store.vizMode.get()).toBe("circle");
  h.click();
  expect(h.store.vizMode.get()).toBe("bars");
  h.click();
  expect(h.store.vizMode.get()).toBe("milkdrop");
});

test("double click opens the overlay and does not cycle", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const canvas = h.milkdropCanvas();
  h.doubleClick();
  const overlay = h.overlay();
  expect(overlay).not.toBeNull();
  expect(
    requiredFixtureValue(
      overlay,
      "double click opens the overlay and does not cycle requires overlay",
    ).lifecycle,
  ).toBe("mounted");
  // The live canvas moved; the session is the same one.
  expect(inPanel(h, canvas)).toBe(false);
  expect(canvas.lifecycle).toBe("mounted");
  expect(h.starts).toHaveLength(1);
  h.frame(DOUBLE_CLICK_MS * 2);
  expect(h.store.vizMode.get()).toBe("milkdrop");
  // The session follows the canvas's size full screen.
  fake.log.length = 0;
  h.resize(canvas, 1280, 720);
  expect(fake.log).toContain("resize 1280x720");
  // Single clicks full screen do nothing.
  h.click();
  h.frame(DOUBLE_CLICK_MS * 2);
  expect(h.store.vizMode.get()).toBe("milkdrop");
  expect(h.overlay()).toBe(overlay);
});

test("Escape closes the overlay and the canvas returns to the panel", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const canvas = h.milkdropCanvas();
  h.resize(canvas, 200, 100);
  h.doubleClick();
  const overlay = requiredFixtureValue(
    h.overlay(),
    "Escape closes the overlay and the canvas returns to the panel requires h.overlay()",
  );
  h.resize(canvas, 1280, 720);
  fake.log.length = 0;
  h.key("Escape");
  expect(overlay.lifecycle).toBe("disposed");
  expect(h.overlay()).toBeNull();
  expect(inPanel(h, canvas)).toBe(true);
  expect(canvas.isHidden()).toBe(false);
  // Back at the panel's size at once, before the renderer reports one.
  expect(fake.log).toContain("resize 200x100");
  expect(fake.disposed).toBe(false);
  // The panel's clicks work again.
  h.click();
  h.frame(DOUBLE_CLICK_MS);
  expect(h.store.vizMode.get()).toBe("wave");
});

test("double click on the full-screen picture closes it", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const canvas = h.milkdropCanvas();
  h.doubleClick();
  const overlay = requiredFixtureValue(
    h.overlay(),
    "double click on the full-screen picture closes it requires h.overlay()",
  );
  h.doubleClick();
  expect(overlay.lifecycle).toBe("disposed");
  expect(inPanel(h, canvas)).toBe(true);
  h.frame(DOUBLE_CLICK_MS * 2);
  expect(h.store.vizMode.get()).toBe("milkdrop");
});

test("keys work while full screen", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  fake.log.length = 0;
  h.key(" ");
  expect(fake.log).toEqual<unknown>([expect.stringMatching(/^load \d+ soft$/)]);
  h.key("h");
  expect(fake.log.at(-1)).toMatch(/^load \d+ hard$/);
  // Closed, the desktop's keys are no longer MilkDrop's.
  h.key("Escape");
  fake.log.length = 0;
  h.key(" ");
  expect(fake.log).toHaveLength(0);
});

test("full screen closes when the viz window closes, on quit, and on a stopped session", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  const first = requiredFixtureValue(
    h.overlay(),
    "full screen closes when the viz window closes, on quit, and on a stopped session requires h.overlay()",
  );
  h.driver.setVizClosed(true);
  expect(first.lifecycle).toBe("disposed");

  h.driver.setVizClosed(false);
  await settle();
  h.doubleClick();
  const second = requiredFixtureValue(
    h.overlay(),
    "full screen closes when the viz window closes, on quit, and on a stopped session requires h.overlay()",
  );
  expect(second).not.toBe(first);
  fake.error("context lost");
  expect(second.lifecycle).toBe("disposed");
  expect(
    h.texts().some((t) => !t.isHidden() && t.getText() === "MilkDrop stopped: context lost"),
  ).toBe(true);

  h.driver.setVizClosed(true);
  h.driver.setVizClosed(false);
  await settle();
  h.doubleClick();
  const third = requiredFixtureValue(
    h.overlay(),
    "full screen closes when the viz window closes, on quit, and on a stopped session requires h.overlay()",
  );
  h.driver.teardown();
  expect(third.lifecycle).toBe("disposed");
});

test("full screen is a presentation overlay, over the windows and the taskbar", async () => {
  const { Z_LAYERS } = await import("../../sdk/platform/z-bands.ts");
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  expect(
    requiredFixtureValue(
      h.overlay(),
      "full screen is a presentation overlay, over the windows and the taskbar requires h.overlay()",
    ).snapshot().state.layout.zIndex,
  ).toBe(Z_LAYERS.presentation);
});

test("the preset name shows over the full-screen picture", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  const overlay = requiredFixtureValue(
    h.overlay(),
    "the preset name shows over the full-screen picture requires h.overlay()",
  );
  fake.presetLoaded(2);
  const label = h.texts().find((t) => t.getText() === "preset-2");
  // Not in the panel, which the overlay covers: on the overlay, after the picture.
  expect(label).toBeUndefined();
  const inOverlay: Text[] = [];
  const walk = (node: WidgetNode) => {
    if (node instanceof Text) inOverlay.push(node);
    node.childNodes.forEach(walk);
  };
  walk(overlay);
  const shown = inOverlay.find((t) => t.getText() === "preset-2");
  expect(shown).toBeDefined();
  expect(
    requiredFixtureValue(
      shown,
      "the preset name shows over the full-screen picture requires shown",
    ).isHidden(),
  ).toBe(false);
  const stage = requiredFixtureValue(
    h.milkdropCanvas().parent,
    "the preset name shows over the full-screen picture requires h.milkdropCanvas().parent",
  );
  expect(
    stage.childNodes.indexOf(
      requiredFixtureValue(
        shown,
        "the preset name shows over the full-screen picture requires shown",
      ),
    ),
  ).toBeGreaterThan(stage.childNodes.indexOf(h.milkdropCanvas()));
  // Closed, the label is the panel's again.
  h.key("Escape");
  expect(h.texts()).toContain(
    requiredFixtureValue(
      shown,
      "the preset name shows over the full-screen picture requires shown",
    ),
  );
});

test("closing full screen hands the canvas back to the panel before the overlay goes", async () => {
  // A renderer that keeps a transferred canvas's surface per root (Skia)
  // adopts it when the panel's tree takes the canvas; disposing the
  // overlay's tree first would close that surface.
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const canvas = h.milkdropCanvas();
  h.doubleClick();
  const overlay = requiredFixtureValue(
    h.overlay(),
    "closing full screen hands the canvas back to the panel before the overlay goes requires h.overlay()",
  );
  const order: string[] = [];
  const renderer = h.recording.renderer;
  const apply = renderer.apply.bind(renderer);
  const unmount = renderer.unmount.bind(renderer);
  const holds = (snapshots: readonly RenderSnapshot[]): boolean =>
    snapshots.some((s) => s.id === canvas.id || holds(s.children));
  renderer.apply = (tree, patches) => {
    if (patches.some((p) => p.type === "children" && holds(p.children)))
      order.push(tree.root.id === overlay.id ? "overlay takes canvas" : "panel takes canvas");
    apply(tree, patches);
  };
  renderer.unmount = (tree) => {
    if (tree.root.id === overlay.id) order.push("overlay unmounted");
    unmount(tree);
  };
  h.key("Escape");
  expect(order).toEqual(["panel takes canvas", "overlay unmounted"]);
});

// ── Suspension ──────────────────────────────────────────────────────────────

test("a suspended Viz window parks MilkDrop, and showing it again resumes it", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.frame();
  fake.log.length = 0;
  h.driver.setVizSuspended(true);
  expect(fake.log).toEqual(["suspend true"]);
  const requests = h.frameRequests;
  h.frame();
  h.frame(AUTO_ADVANCE_MS * 2);
  // No audio, no preset ticks, and the frame loop rests.
  expect(fake.log).toEqual(["suspend true"]);
  expect(h.frameRequests).toBeLessThanOrEqual(requests + 1);
  const rested = h.frameRequests;
  h.frame();
  expect(h.frameRequests).toBe(rested);
  // Playing audio keeps the painter loop for the tray, but MilkDrop stays parked.
  h.driver.startViz();
  h.frame();
  h.frame();
  expect(fake.log).toEqual(["suspend true"]);
  h.driver.pauseViz();
  h.driver.setVizSuspended(false);
  h.frame();
  h.frame();
  expect(fake.log[1]).toBe("suspend false");
  expect(fake.log.filter((l) => l.startsWith("audio"))).toHaveLength(2);
  // The first frame after resuming carries no time jump.
  expect(fake.log[2]).toBe("audio null 0");
});

test("a session that becomes ready while the Viz is suspended starts parked", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  h.driver.setVizSuspended(true);
  await settle();
  expect(fake.log).toContain("suspend true");
  fake.log.length = 0;
  h.frame();
  h.frame();
  expect(fake.log.filter((l) => l.startsWith("audio"))).toHaveLength(0);
});

test("full screen ignores the Viz window's suspension", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  expect(h.overlay()).not.toBeNull();
  fake.log.length = 0;
  h.driver.setVizSuspended(true);
  h.frame();
  h.frame();
  expect(fake.log).not.toContain("suspend true");
  expect(fake.log.filter((l) => l.startsWith("audio"))).toHaveLength(2);
  // Back in a panel nobody can see: now it parks.
  h.doubleClick();
  expect(h.overlay()).toBeNull();
  expect(fake.log.at(-1)).toBe("suspend true");
  fake.log.length = 0;
  h.frame();
  expect(fake.log.filter((l) => l.startsWith("audio"))).toHaveLength(0);
});

test("double click while MilkDrop is loading opens no full screen", () => {
  const h = harness(() => new Promise(() => {}));
  toMilkdrop(h);
  h.doubleClick();
  expect(h.overlay()).toBeNull();
  expect(h.store.vizMode.get()).toBe("milkdrop");
});

test("Choose Preset… loads the picked preset softly and makes it the playlist's", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  const first = Number(
    requiredFixtureValue(
      fake.log.find((l) => l.startsWith("load")),
      '  requires fake.log.find((l) => l.startsWith("load"))',
    ).split(" ")[1],
  );
  fake.log.length = 0;
  // The chooser hangs from the Viz panel's rect, and measures itself to place.
  for (const [width, height] of [
    [600, 300],
    [520, 200],
  ])
    h.recording.renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: width, bottom: height, width, height },
    });
  h.driver.openPresetChooser();
  // Rows are in pack order; the first is chosen. Move to another and pick it.
  const target = first === 2 ? 3 : 2;
  for (let i = 0; i < target; i++) h.key("ArrowDown");
  h.key("Enter");
  expect(fake.log).toEqual([`load ${String(target)} soft`]);
  // Back goes to the preset showing before the pick.
  fake.log.length = 0;
  expect(h.driver.milkdropKey("Backspace")).toBe(true);
  expect(fake.log).toEqual([`load ${String(first)} soft`]);
});

// ── MilkDrop picture clicks ─────────────────────────────────────────────────

test("a single click on MilkDrop cycles the visualizer", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.click();
  h.frame(DOUBLE_CLICK_MS);
  expect(h.store.vizMode.get()).toBe("wave");
});

test("a click that activates the Viz leaves MilkDrop showing", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.click(1, true);
  h.frame(DOUBLE_CLICK_MS);
  expect(h.store.vizMode.get()).toBe("milkdrop");
  expect(fake.disposed).toBe(false);
  h.click();
  h.frame(DOUBLE_CLICK_MS);
  expect(h.store.vizMode.get()).toBe("wave");
});

test("a double click opens full screen", async () => {
  const fake = fakeSession();
  const h = harness(() => fixturePromise(() => fake.session));
  toMilkdrop(h);
  await settle();
  h.doubleClick();
  expect(h.overlay()).not.toBeNull();
  h.frame(DOUBLE_CLICK_MS * 2);
  expect(h.store.vizMode.get()).toBe("milkdrop");
});

test("other modes cycle on the first click", () => {
  const h = harness(() => new Promise(() => {}));
  h.click();
  expect(h.store.vizMode.get()).toBe("circle");
});

test("the loading status shows how far MilkDrop has got", () => {
  const h = harness(() => new Promise(() => {}));
  toMilkdrop(h);
  const status = () => h.texts().find((t) => !t.isHidden() && t.getText().startsWith("Loading"));
  expect(
    requiredFixtureValue(
      status(),
      "the loading status shows how far MilkDrop has got requires status()",
    ).getText(),
  ).toBe("Loading MilkDrop…");
  const report = requiredFixtureValue(
    h.starts[0].options.onProgress,
    "the loading status shows how far MilkDrop has got requires h.starts[0].options.onProgress",
  );
  // The engine can be ready before the presets' first byte: no "0.0 MB".
  report({ loaded: 0, total: null });
  expect(
    requiredFixtureValue(
      status(),
      "the loading status shows how far MilkDrop has got requires status()",
    ).getText(),
  ).toBe("Loading MilkDrop…");
  report({ loaded: 42, total: 100 });
  expect(
    requiredFixtureValue(
      status(),
      "the loading status shows how far MilkDrop has got requires status()",
    ).getText(),
  ).toBe("Loading MilkDrop… 42%");
  report({ loaded: 100, total: 100 });
  expect(
    requiredFixtureValue(
      status(),
      "the loading status shows how far MilkDrop has got requires status()",
    ).getText(),
  ).toBe("Loading MilkDrop… 100%");
  report({ loaded: 4_200_000, total: null });
  expect(
    requiredFixtureValue(
      status(),
      "the loading status shows how far MilkDrop has got requires status()",
    ).getText(),
  ).toBe("Loading MilkDrop… 4.2 MB");
  // A run that was left reports nothing over the next mode.
  h.click();
  h.frame(DOUBLE_CLICK_MS);
  report({ loaded: 50, total: 100 });
  expect(h.texts().some((t) => !t.isHidden() && t.getText().startsWith("Loading"))).toBe(false);
});

test("while MilkDrop loads, its status line takes the picture's clicks", () => {
  return fixturePromise(() => {
    const h = harness(() => new Promise(() => {}));
    toMilkdrop(h);
    const status = requiredFixtureValue(
      h.texts().find((t) => !t.isHidden() && t.getText().startsWith("Loading")),
      'while MilkDrop loads, its status line takes the picture\'s clicks requires h.texts().find((t) => !t.isHidden() && t.getText().startsWith("Loading"))',
    );
    const press = (clickCount: number) =>
      h.recording.renderer.emit({
        type: "press",
        id: status.id,
        button: 0,
        clientX: 10,
        clientY: 10,
        clickCount,
        bounds: { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
    // A double-click over the loading panel: no cycle (twice, before), no full screen.
    press(1);
    press(2);
    h.frame(DOUBLE_CLICK_MS * 2);
    expect(h.store.vizMode.get()).toBe("milkdrop");
    expect(h.overlay()).toBeNull();
    // A single click changes the mode after the double-click wait.
    press(1);
    expect(h.store.vizMode.get()).toBe("milkdrop");
    h.frame(DOUBLE_CLICK_MS);
    expect(h.store.vizMode.get()).toBe("wave");
  });
});

test("an unavailable MilkDrop's message still cycles on a click", async () => {
  const h = harness(() => {
    return fixturePromise(() => {
      throw new MilkdropUnavailableError("MilkDrop needs WebGL2");
    });
  }, new Map());
  toMilkdrop(h);
  await settle();
  const status = requiredFixtureValue(
    h.texts().find((t) => !t.isHidden() && t.getText().startsWith("MilkDrop")),
    'an unavailable MilkDrop\'s message still cycles on a click requires h.texts().find((t) => !t.isHidden() && t.getText().startsWith("MilkDrop"))',
  );
  h.recording.renderer.emit({
    type: "press",
    id: status.id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(h.store.vizMode.get()).toBe("wave");
});
