import { afterEach, beforeEach, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type {
  EngineSessionEvents,
  EngineSessionFactory,
} from "../../sdk/gui/internal/engine-sessions.ts";
import type { RenderCommand, RenderResult } from "../../sdk/platform/renderer/types.ts";
import { createSurfTab } from "./tab-view.ts";

/** A UI environment to mount in, whose host offers the stand-in Gecko: an
 *  engine session starts only for a surface whose host has the engine. */
let gecko: EngineSessionFactory | null = null;
const hosted = () =>
  recordingEnvironment(320, true, {
    host: {
      sessions: {
        engine: (kind) => (kind === "gecko" ? gecko : null),
        webContent: () => null,
        pdf: () => null,
      },
    },
  }).environment;

/** A renderer that answers layout measurements (the engine's canvas reads one). */
class MeasuringRenderer extends RecordingRenderer {
  override command(tree: Parameters<RecordingRenderer["command"]>[0], command: RenderCommand) {
    if (command.type === "measure-layout")
      return {
        type: "rect",
        rect: { left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480 },
      } satisfies RenderResult;
    return super.command(tree, command);
  }
}

/** A stand-in Gecko session: every address the surface hands it (the start's
 *  and later loads), and its navigation and parking. */
let engine: {
  loads: { url: string }[];
  calls: unknown[];
  events: EngineSessionEvents | null;
};
beforeEach(() => {
  engine = { loads: [], calls: [], events: null };
  gecko = {
    label: "Gecko",
    start: async (_canvas, load, events) => {
      engine.loads.push({ url: load.url });
      engine.events = events;
      return {
        dispose: async () => {},
        load: (next) => void engine.loads.push({ url: next.url }),
        back: () => void engine.calls.push("back"),
        forward: () => void engine.calls.push("forward"),
        park: (parked) => void engine.calls.push(parked ? "park" : "unpark"),
        ownsStatus: true,
      };
    },
  };
});
afterEach(() => {
  gecko = null;
});

const loads = () => engine.loads;
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

function tab() {
  const opened: string[] = [];
  const view = createSurfTab({
    name: "t",
    openTab: (url) => opened.push(url),
    frames: () => Promise.resolve(),
  });
  const renderer = new MeasuringRenderer();
  return { view, renderer, opened };
}

test("a page opened while its tab is hidden loads when the tab is first shown", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(0);
  expect(view.loading.get()).toBe(true);
  view.setShown(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(loads()).toHaveLength(1);
});

test("a shown tab whose pane is not mounted yet holds its load", async () => {
  const { view } = tab();
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(0);
});

test("a shown, mounted tab loads straight away; hiding parks the engine", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads()).toHaveLength(1);
  await settle();
  expect(engine.calls).toEqual([]);
  view.setShown(false);
  expect(engine.calls).toEqual(["park"]);
  view.setShown(true);
  expect(engine.calls).toEqual(["park", "unpark"]);
});

test("a blank tab reads New Tab, and its title follows the page", async () => {
  const { view } = tab();
  expect(view.title.get()).toBe("New Tab");
  expect(view.icon.get()).toBe("globe");
  await view.navigate("gopher://old.test/");
  expect(view.title.get()).toBe("Unsupported address");
});

test("disposing the pane disposes the tab", () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.pane.dispose();
  view.setShown(true);
  expect(view.pane.lifecycle).toBe("disposed");
});

test("a bare web domain loads as HTTPS", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("google.com");
  expect(view.currentUrl()).toBe("https://google.com");
  expect(loads()[0]).toEqual({ url: "https://google.com" });
  view.dispose();
});

test("history lists a tab's pages and selecting an entry uses engine session navigation", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  for (const path of ["one", "two", "three"]) {
    await view.navigate(`https://example.test/${path}`);
    await settle();
  }
  expect(view.history.get()).toEqual({
    entries: ["one", "two", "three"].map((path) => ({ url: `https://example.test/${path}` })),
    currentIndex: 2,
  });
  await view.goToHistory(0);
  expect(view.history.get().currentIndex).toBe(0);
  expect(view.currentUrl()).toBe("https://example.test/one");
  expect(engine.calls.filter((call) => call === "back")).toHaveLength(2);
  await view.goToHistory(2);
  expect(view.history.get().currentIndex).toBe(2);
  expect(engine.calls.filter((call) => call === "forward")).toHaveLength(2);
  view.dispose();
});

test("Gecko location updates preserve the peer key separately from the friendly address", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root", hosted());
  view.setShown(true);
  await view.navigate("https://example.test/");
  await settle();
  const events = engine.events!;
  const pubkey = "0123456789abcdef".repeat(4);
  for (const [change, path] of [
    ["seed", "/"],
    ["redirect", "/docs?q=yore#top"],
    ["navigate", "/next"],
  ] as const) {
    events.location(
      { kind: "yore", url: `yore://alice${path}`, hostname: "alice", pubkey, path },
      change,
    );
    expect(view.address.get()).toBe(`yore://alice${path}`);
    expect(view.editAddress()).toBe(`yore://${pubkey}${path}`);
    expect(view.currentUrl()).toBe(`yore://${pubkey}${path}`);
  }
  events.location({ kind: "http", url: "https://example.test/away" }, "redirect");
  expect(view.address.get()).toBe("https://example.test/away");
  expect(view.editAddress()).toBe("https://example.test/away");
  view.dispose();
});
