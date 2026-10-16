import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { provideEngineBusyNotice, engineOwner, type EngineBusyNotice } from "../engine-services.ts";
import { EngineSurface } from "./engine-surface.ts";
import { Window } from "./window.ts";

test("EngineSurface keeps injection identity and lifecycle behind closed commands", () => {
  const renderer = new RecordingRenderer();
  const surface = new EngineSurface("gecko").park();
  surface.mount(renderer, "surf");

  expect(surface.snapshot()).toMatchObject({
    kind: "engine-surface",
    state: { content: { engineSurface: { kind: "gecko", parked: true } } },
  });

  surface.unpark().load({ url: "yore://alice/", pubkey: "abcd" }).reload().back().forward();
  expect(renderer.commands).toEqual([
    {
      type: "engine-surface",
      id: surface.id,
      action: { type: "load", options: { url: "yore://alice/", pubkey: "abcd" } },
    },
    { type: "engine-surface", id: surface.id, action: { type: "reload" } },
    { type: "engine-surface", id: surface.id, action: { type: "back" } },
    { type: "engine-surface", id: surface.id, action: { type: "forward" } },
  ]);
});

test("EngineSurface reports only value-shaped browser chrome events", () => {
  const renderer = new RecordingRenderer();
  const surface = new EngineSurface("gecko");
  const calls: unknown[] = [];
  surface
    .onStatus((message) => calls.push(["status", message]))
    .onLocation(({ location, change }) => calls.push(["location", location, change]))
    .onTitle((title) => calls.push(["title", title]))
    .onNewWindow((url) => calls.push(["window", url]));
  surface.mount(renderer, "surf");

  renderer.emit({ type: "engine-surface-status", id: surface.id, message: "Done" });
  renderer.emit({
    type: "engine-surface-location",
    id: surface.id,
    location: { kind: "http", url: "https://example.com/" },
    change: "navigate",
  });
  renderer.emit({ type: "engine-surface-title", id: surface.id, title: "Example" });
  renderer.emit({
    type: "engine-surface-new-window",
    id: surface.id,
    url: "https://example.com/new",
  });

  expect(calls).toEqual([
    ["status", "Done"],
    ["location", { kind: "http", url: "https://example.com/" }, "navigate"],
    ["title", "Example"],
    ["window", "https://example.com/new"],
  ]);
});

test("EngineSurface's engine can change until it is realized, no implicit default", () => {
  const surface = new EngineSurface();
  expect(surface.getEngine()).toBe("");
  surface.engine("classicube");
  expect(surface.getEngine()).toBe("classicube");
  expect(surface.snapshot()).toMatchObject({
    state: { content: { engineSurface: { kind: "classicube", parked: false } } },
  });
});

test("the composition root resolves only a live surface's semantic owner", () => {
  const surface = new EngineSurface("test-engine");
  const window = new Window().child(surface);
  expect(engineOwner(surface.id)).toBe(window);
  surface.dispose();
  expect(engineOwner(surface.id)).toBeNull();
});

test("boot status composes its overlay only after receiving text", () => {
  const renderer = new RecordingRenderer();
  const surface = new EngineSurface("test-engine");
  surface.mount(renderer, "test");
  expect(surface.childNodes).toHaveLength(0);
  for (const message of [null, ""]) {
    renderer.emit({ type: "engine-surface-overlay", id: surface.id, message });
    expect(surface.childNodes).toHaveLength(0);
  }
  renderer.emit({ type: "engine-surface-overlay", id: surface.id, message: "Starting…" });
  expect(surface.childNodes).toHaveLength(1);
  expect(JSON.stringify(surface.snapshot())).toContain("Starting…");
  renderer.emit({ type: "engine-surface-overlay", id: surface.id, message: null });
  expect(JSON.stringify(surface.snapshot())).not.toContain("Starting…");
  renderer.emit({ type: "engine-surface-overlay", id: surface.id, message: "Retrying…" });
  expect(surface.childNodes).toHaveLength(1);
  expect(JSON.stringify(surface.snapshot())).toContain("Retrying…");
  surface.dispose();
});

test("a busy engine reports onBusy and has the desktop tell the user, until the surface goes", () => {
  const notices: EngineBusyNotice[] = [];
  provideEngineBusyNotice((notice) => notices.push(notice));
  try {
    const renderer = new RecordingRenderer();
    const busy: unknown[] = [];
    const surface = new EngineSurface("doom").onBusy((sample) => busy.push(sample));
    surface.mount(renderer, "doom");
    renderer.emit({
      type: "engine-surface-busy",
      id: surface.id,
      engine: "DOOM",
      holder: "ClassiCube",
    });
    expect(busy).toEqual([{ engine: "DOOM", holder: "ClassiCube" }]);
    expect(notices.map(({ engine, holder }) => ({ engine, holder }))).toEqual([
      { engine: "DOOM", holder: "ClassiCube" },
    ]);
    expect(notices[0]!.signal.aborted).toBe(false);
    surface.dispose();
    expect(notices[0]!.signal.aborted).toBe(true);
  } finally {
    provideEngineBusyNotice(null);
  }
});

test("A session-backed engine composes a Canvas and never asks the renderer for a capability", async () => {
  const { provideEngineSession } = await import("../engine-sessions.ts");
  const { Canvas } = await import("./canvas.ts");
  const { admitSkiaSnapshots } =
    await import("../../../platform/renderer/skia-capability-admission.ts");
  const started: { canvas: unknown; url: string }[] = [];
  let disposed = 0;
  let finish!: () => void;
  const stop = provideEngineSession("test-session", {
    label: "Test",
    start(canvas, load, events) {
      started.push({ canvas, url: load.url });
      events.title("Hello");
      return new Promise((resolve) => {
        finish = () => resolve({ dispose: async () => void (disposed += 1) });
      });
    },
  });
  try {
    const renderer = new RecordingRenderer();
    const statuses: string[] = [];
    const titles: string[] = [];
    const surface = new EngineSurface("test-session")
      .onStatus((message) => statuses.push(message))
      .onTitle((title) => titles.push(title));
    surface.mount(renderer, "app");
    expect(surface.snapshot().state.content.engineSurface).toBeUndefined();
    expect(admitSkiaSnapshots([surface.snapshot()], "initial-snapshot").type).toBe(
      "admitted-for-current-checks",
    );

    renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 },
    });
    surface.load({ url: "test://one" }).load({ url: "test://two" });
    expect(started).toHaveLength(1); // an engine starts once
    expect(started[0]!.url).toBe("test://one");
    expect(started[0]!.canvas).toBeInstanceOf(Canvas);
    expect(renderer.commands.filter((c) => c.type === "engine-surface")).toEqual([]);
    const display = started[0]!.canvas as InstanceType<typeof Canvas>;
    expect(JSON.stringify(display.snapshot().state.layout)).toContain("320");
    expect(titles).toEqual(["Hello"]);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(statuses).toEqual(["Loading…", "Ready"]);

    surface.dispose();
    await Promise.resolve();
    expect(disposed).toBe(1);
  } finally {
    stop();
  }
});
