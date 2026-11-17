import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import type { RenderCommand, RenderResult } from "../../../platform/renderer/types.ts";
import type {
  EngineSession,
  EngineSessionEvents,
  EngineSessionFactory,
  EngineSessionStage,
} from "../engine-sessions.ts";
import type { EngineSurfaceLoad } from "../../../platform/renderer/engine-surface-contract.ts";
import { admitSkiaSnapshots } from "../../../platform/renderer/skia-capability-admission.ts";
import { EngineSurface } from "./engine-surface.ts";
import { Canvas } from "./canvas.ts";
import { Window } from "./window.ts";

/** A renderer that answers every layout measurement with a 320×200 box. */
class MeasuringRenderer extends RecordingRenderer {
  override command(tree: Parameters<RecordingRenderer["command"]>[0], command: RenderCommand) {
    if (command.type === "measure-layout") {
      this.commands.push(command);
      return {
        type: "rect",
        rect: { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 },
      } satisfies RenderResult;
    }
    return super.command(tree, command);
  }
}

/** The engines the hosted environments offer, looked up when a surface asks. */
const registered = new Map<string, EngineSessionFactory>();

/** A UI environment to mount in: a session starts only for a surface whose
 *  environment's host offers that engine. */
const hosted = () =>
  recordingEnvironment(320, true, {
    host: {
      sessions: {
        engine: (kind) => registered.get(kind) ?? null,
        webContent: () => null,
        pdf: () => null,
      },
    },
  }).environment;

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

interface FakeEngine {
  readonly starts: { canvas: Canvas; load: EngineSurfaceLoad }[];
  readonly calls: unknown[];
  events: EngineSessionEvents | null;
  stage: EngineSessionStage | null;
  /** Settles the pending start: a session, or a failure. */
  finish(error?: Error): void;
  stop(): void;
}

/** Registers `kind` with a session that records what the surface asks of it. */
function fakeEngine(kind: string, options: { ownsStatus?: boolean; sync?: boolean } = {}) {
  const engine: FakeEngine = {
    starts: [],
    calls: [],
    events: null,
    stage: null,
    finish: () => {},
    stop: () => {},
  };
  const session: EngineSession = {
    dispose: () => fixturePromise(() => void engine.calls.push(["dispose"])),
    load: (load) => void engine.calls.push(["load", load.url]),
    reload: () => void engine.calls.push(["reload"]),
    back: () => void engine.calls.push(["back"]),
    forward: () => void engine.calls.push(["forward"]),
    park: (parked) => void engine.calls.push(["park", parked]),
    ownsStatus: options.ownsStatus,
  };
  const factory: EngineSessionFactory = {
    label: "Test",
    start(canvas, load, events, _signal, stage) {
      engine.starts.push({ canvas, load });
      engine.events = events;
      engine.stage = stage;
      if (options.sync) return Promise.resolve(session);
      return new Promise((resolve, reject) => {
        engine.finish = (error) => {
          if (error) reject(error);
          else resolve(session);
        };
      });
    },
  };
  registered.set(kind, factory);
  engine.stop = () => void registered.delete(kind);
  return engine;
}

test("a session-backed engine composes a Canvas and never asks the renderer for a capability", async () => {
  const engine = fakeEngine("test-session");
  try {
    const renderer = new MeasuringRenderer();
    const statuses: string[] = [];
    const surface = new EngineSurface("test-session").onStatus((message) => statuses.push(message));
    widgetKernel(surface).mount(renderer, "app", hosted());
    expect(admitSkiaSnapshots([widgetKernel(surface).snapshot()], "initial-snapshot").type).toBe(
      "admitted-for-current-checks",
    );

    surface.load({ url: "test://one" }).load({ url: "test://two" });
    expect(engine.starts).toHaveLength(1); // an engine starts once
    expect(engine.starts[0].load.url).toBe("test://one");
    expect(engine.starts[0].canvas).toBeInstanceOf(Canvas);
    expect(JSON.stringify(widgetKernel(engine.starts[0].canvas).snapshot().state.layout)).toContain(
      "320",
    );
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Loading Test…");
    engine.finish();
    await settle();
    expect(statuses).toEqual(["Loading…", "Ready"]);
    // The load made while it started reaches the session once it is up.
    expect(engine.calls).toEqual([["load", "test://two"]]);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).not.toContain("Loading Test…");

    surface.load({ url: "test://three" }).reload().back().forward();
    expect(engine.calls.slice(1)).toEqual([
      ["load", "test://three"],
      ["reload"],
      ["back"],
      ["forward"],
    ]);

    surface.dispose();
    await settle();
    expect(engine.calls.at(-1)).toEqual(["dispose"]);
  } finally {
    engine.stop();
  }
});

test("an unmounted surface holds no load: nothing starts until it is mounted", () => {
  const engine = fakeEngine("test-unmounted");
  try {
    new EngineSurface("test-unmounted").load({ url: "test://x" });
    expect(engine.starts).toHaveLength(0);
  } finally {
    engine.stop();
  }
});

test("the session's events reach the surface's handlers as values", async () => {
  const engine = fakeEngine("test-events", { ownsStatus: true, sync: true });
  try {
    const surface = new EngineSurface("test-events");
    const calls: unknown[] = [];
    surface
      .onStatus((message) => calls.push(["status", message]))
      .onLocation(({ location, change }) => calls.push(["location", location, change]))
      .onTitle((title) => calls.push(["title", title]))
      .onNewWindow((url) => calls.push(["window", url]));
    widgetKernel(surface).mount(new MeasuringRenderer(), "surf", hosted());
    surface.load({ url: "https://example.com/" });
    await settle();
    calls.length = 0; // "Loading…" from the start

    const events = requiredFixtureValue(
      engine.events,
      "the session's events reach the surface's handlers as values requires engine.events",
    );
    events.status("Done");
    events.location({ kind: "http", url: "https://example.com/" }, "navigate");
    events.title("Example");
    events.newWindow("https://example.com/new");
    expect(calls).toEqual([
      ["status", "Done"],
      ["location", { kind: "http", url: "https://example.com/" }, "navigate"],
      ["title", "Example"],
      ["window", "https://example.com/new"],
    ]);
    // A session that owns its status keeps the overlay until it says so.
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Loading Test…");
    events.overlay("Retrying…");
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Retrying…");
    events.overlay(null);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).not.toContain("Retrying…");
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("a session's stage gives layers over the engine and the surface's window", async () => {
  const engine = fakeEngine("test-stage", { sync: true });
  try {
    const surface = new EngineSurface("test-stage");
    const window = new Window().child(surface);
    widgetKernel(window).mount(new MeasuringRenderer(), "app", hosted());
    surface.load({ url: "test://x" });
    await settle();
    const stage = requiredFixtureValue(
      engine.stage,
      "a session's stage gives layers over the engine and the surface's window requires engine.stage",
    );
    expect(stage.owner()).toBe(window);
    expect(stage.layer()).toBeInstanceOf(Canvas);
    window.dispose();
  } finally {
    engine.stop();
  }
});

test("a stopped session can be restarted by Reload at its latest address", async () => {
  const engine = fakeEngine("test-stopped", { sync: true, ownsStatus: true });
  try {
    const surface = new EngineSurface("test-stopped");
    widgetKernel(surface).mount(new MeasuringRenderer(), "app", hosted());
    surface.load({ url: "test://first" });
    await settle();
    surface.load({ url: "test://latest" });
    requiredFixtureValue(
      engine.events,
      "a stopped session can be restarted by Reload at its latest address requires engine.events",
    ).status("Error: engine stopped");
    requiredFixtureValue(
      engine.events,
      "a stopped session can be restarted by Reload at its latest address requires engine.events",
    ).overlay("Engine stopped");
    requiredFixtureValue(
      engine.events,
      "a stopped session can be restarted by Reload at its latest address requires engine.events",
    ).stopped?.();
    expect(engine.calls).toContainEqual(["dispose"]);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Engine stopped");

    surface.reload();
    await settle();
    expect(engine.starts.map((start) => start.load.url)).toEqual(["test://first", "test://latest"]);
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("a stopped start discards its queued load before the next session", async () => {
  const engine = fakeEngine("test-stopped-start");
  try {
    const surface = new EngineSurface("test-stopped-start");
    widgetKernel(surface).mount(new MeasuringRenderer(), "app", hosted());
    surface.load({ url: "test://first" });
    surface.load({ url: "test://stale" });
    requiredFixtureValue(
      engine.events,
      "a stopped start discards its queued load before the next session requires engine.events",
    ).stopped?.();
    surface.load({ url: "test://fresh" });
    engine.finish();
    await settle();
    expect(engine.starts.map((start) => start.load.url)).toEqual(["test://first", "test://fresh"]);
    expect(engine.calls).not.toContainEqual(["load", "test://stale"]);
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("park hides the engine and tells the session; unpark shows it again", async () => {
  const engine = fakeEngine("test-park", { sync: true });
  try {
    const surface = new EngineSurface("test-park").park();
    widgetKernel(surface).mount(new MeasuringRenderer(), "app", hosted());
    surface.load({ url: "test://x" });
    await settle();
    // A session that starts while its surface is parked starts parked.
    expect(engine.calls).toEqual([["park", true]]);
    const stage = requiredFixtureValue(
      surface.childNodes.find((node) => node.childNodes.includes(engine.starts[0].canvas)),
      "park hides the engine and tells the session; unpark shows it again requires surface.childNodes.find((node) => node.childNodes.includes(engine.starts[0].canvas), )",
    );
    expect(widgetKernel(stage).state.layout.hidden).toBe(true);

    surface.unpark().unpark();
    expect(engine.calls).toEqual([
      ["park", true],
      ["park", false],
    ]);
    expect(widgetKernel(stage).state.layout.hidden).toBeFalsy();
    surface.park();
    expect(engine.calls.at(-1)).toEqual(["park", true]);
    expect(widgetKernel(stage).state.layout.hidden).toBe(true);
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("an engine that fails to start reports the error, and a later load starts it again", async () => {
  const engine = fakeEngine("test-failing");
  try {
    const statuses: string[] = [];
    const surface = new EngineSurface("test-failing").onStatus((m) => statuses.push(m));
    widgetKernel(surface).mount(new MeasuringRenderer(), "app", hosted());
    surface.load({ url: "test://x" });
    engine.finish(new Error("disc missing"));
    await settle();
    expect(statuses).toEqual(["Loading…", "Error: disc missing"]);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Error: disc missing");

    surface.reload();
    expect(engine.starts).toHaveLength(2);
    expect(engine.starts[1].load.url).toBe("test://x");
    engine.finish();
    await settle();
    expect(statuses.at(-1)).toBe("Ready");
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("a surface for an engine nobody registered says so", () => {
  const statuses: string[] = [];
  const surface = new EngineSurface("nonesuch").onStatus((message) => statuses.push(message));
  widgetKernel(surface).mount(new MeasuringRenderer(), "app", hosted());
  surface.load({ url: "nonesuch://x" });
  expect(statuses).toEqual(['Error: no engine named "nonesuch"']);
  expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain(
    'no engine named \\"nonesuch\\"',
  );
  surface.dispose();
});

test("boot status composes its overlay only after receiving text", async () => {
  const engine = fakeEngine("test-overlay", { ownsStatus: true, sync: true });
  try {
    const surface = new EngineSurface("test-overlay");
    widgetKernel(surface).mount(new MeasuringRenderer(), "test", hosted());
    expect(surface.childNodes).toHaveLength(0);
    surface.load({ url: "test://x" });
    await settle();
    const overlays = () => surface.childNodes.length - 1; // less the stage
    expect(overlays()).toBe(1);
    requiredFixtureValue(
      engine.events,
      "boot status composes its overlay only after receiving text requires engine.events",
    ).overlay(null);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).not.toContain("Loading Test…");
    requiredFixtureValue(
      engine.events,
      "boot status composes its overlay only after receiving text requires engine.events",
    ).overlay("Retrying…");
    expect(overlays()).toBe(1);
    expect(JSON.stringify(widgetKernel(surface).snapshot())).toContain("Retrying…");
    surface.dispose();
  } finally {
    engine.stop();
  }
});

test("EngineSurface's engine can change until it is realized, no implicit default", async () => {
  const surface = new EngineSurface();
  expect(surface.getEngine()).toBe("");
  surface.engine("classicube");
  expect(surface.getEngine()).toBe("classicube");

  const engine = fakeEngine("test-fixed", { sync: true });
  try {
    const started = new EngineSurface("test-fixed");
    widgetKernel(started).mount(new MeasuringRenderer(), "app", hosted());
    started.load({ url: "test://x" });
    await settle();
    started.engine("classicube");
    expect(started.getEngine()).toBe("test-fixed");
    started.dispose();
  } finally {
    engine.stop();
  }
});

test("onBusy keeps its handler and chains", () => {
  const surface = new EngineSurface("doom");
  expect(surface.onBusy(() => {})).toBe(surface);
  surface.dispose();
});

test("a surface mounted with no UI environment never starts a session, and says so", () => {
  const engine = fakeEngine("test-headless");
  try {
    const statuses: string[] = [];
    const surface = new EngineSurface("test-headless").onStatus((message) =>
      statuses.push(message),
    );
    widgetKernel(surface).mount(new MeasuringRenderer(), "recording");
    surface.load({ url: "test://x" });
    expect(engine.starts).toHaveLength(0);
    expect(statuses).toEqual(["Error: an engine needs a desktop to run in"]);
  } finally {
    engine.stop();
  }
});

test("a surface loaded while detached, then mounted on a root with no host, says so", async () => {
  const engine = fakeEngine("test-detached");
  try {
    const statuses: string[] = [];
    const surface = new EngineSurface("test-detached").onStatus((message) =>
      statuses.push(message),
    );
    surface.load({ url: "test://x" });
    widgetKernel(surface).mount(new MeasuringRenderer(), "bare");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(engine.starts).toHaveLength(0);
    expect(statuses).toEqual(["Error: an engine needs a desktop to run in"]);
  } finally {
    engine.stop();
  }
});

test("a surface whose host offers no sessions, or not its engine, starts nothing and says so", () => {
  const engine = fakeEngine("test-elsewhere");
  try {
    const statuses: string[] = [];
    const none = new EngineSurface("test-elsewhere").onStatus((message) => statuses.push(message));
    widgetKernel(none).mount(new MeasuringRenderer(), "app", recordingEnvironment().environment);
    none.load({ url: "test://x" });
    const other = new EngineSurface("test-elsewhere").onStatus((message) => statuses.push(message));
    widgetKernel(other).mount(
      new MeasuringRenderer(),
      "app",
      recordingEnvironment(320, true, {
        host: { sessions: { engine: () => null, webContent: () => null, pdf: () => null } },
      }).environment,
    );
    other.load({ url: "test://x" });
    expect(engine.starts).toHaveLength(0);
    expect(statuses).toEqual([
      'Error: no engine named "test-elsewhere"',
      'Error: no engine named "test-elsewhere"',
    ]);
  } finally {
    engine.stop();
  }
});
