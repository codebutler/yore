import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { createSurfTab } from "./tab-view.ts";

const loads = (renderer: RecordingRenderer) =>
  renderer.commands.filter(
    (command) => command.type === "engine-surface" && command.action.type === "load",
  );

function tab() {
  const opened: string[] = [];
  const view = createSurfTab({
    name: "t",
    openTab: (url) => opened.push(url),
    frames: () => Promise.resolve(),
  });
  const renderer = new RecordingRenderer();
  return { view, renderer, opened };
}

test("a page opened while its tab is hidden loads when the tab is first shown", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(0);
  expect(view.loading.get()).toBe(true);
  view.setShown(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(loads(renderer)).toHaveLength(1);
});

test("a shown tab whose pane is not mounted yet holds its load", async () => {
  const { view, renderer } = tab();
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(0);
});

test("a shown, mounted tab loads straight away; hiding parks the engine", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.setShown(true);
  await view.navigate("http://example.test/");
  expect(loads(renderer)).toHaveLength(1);
  const engine = view.pane.childNodes[1]!;
  expect(engine.state.content.engineSurface?.parked).toBe(false);
  view.setShown(false);
  expect(engine.state.content.engineSurface?.parked).toBe(true);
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
  view.pane.mount(renderer, "root");
  view.pane.dispose();
  view.setShown(true);
  expect(view.pane.lifecycle).toBe("disposed");
});

test("a bare web domain loads as HTTPS", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.setShown(true);
  await view.navigate("google.com");
  expect(view.currentUrl()).toBe("https://google.com");
  expect(loads(renderer)[0]).toMatchObject({
    action: { options: { url: "https://google.com" } },
  });
  view.dispose();
});

test("history lists a tab's pages and selecting an entry uses engine session navigation", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.setShown(true);
  for (const path of ["one", "two", "three"]) {
    await view.navigate(`https://example.test/${path}`);
  }
  expect(view.history.get()).toEqual({
    entries: ["one", "two", "three"].map((path) => ({ url: `https://example.test/${path}` })),
    currentIndex: 2,
  });
  await view.goToHistory(0);
  expect(view.history.get().currentIndex).toBe(0);
  expect(view.currentUrl()).toBe("https://example.test/one");
  expect(
    renderer.commands.filter(
      (command) => command.type === "engine-surface" && command.action.type === "back",
    ),
  ).toHaveLength(2);
  await view.goToHistory(2);
  expect(view.history.get().currentIndex).toBe(2);
  expect(
    renderer.commands.filter(
      (command) => command.type === "engine-surface" && command.action.type === "forward",
    ),
  ).toHaveLength(2);
  view.dispose();
});

test("Gecko location updates preserve the peer key separately from the friendly address", async () => {
  const { view, renderer } = tab();
  view.pane.mount(renderer, "root");
  view.setShown(true);
  await view.navigate("https://example.test/");
  const engine = view.pane.childNodes[1]!;
  const pubkey = "0123456789abcdef".repeat(4);
  for (const [change, path] of [
    ["seed", "/"],
    ["redirect", "/docs?q=yore#top"],
    ["navigate", "/next"],
  ] as const) {
    renderer.emit({
      type: "engine-surface-location",
      id: engine.id,
      change,
      location: { kind: "yore", url: `yore://alice${path}`, hostname: "alice", pubkey, path },
    });
    expect(view.address.get()).toBe(`yore://alice${path}`);
    expect(view.editAddress()).toBe(`yore://${pubkey}${path}`);
    expect(view.currentUrl()).toBe(`yore://${pubkey}${path}`);
  }
  renderer.emit({
    type: "engine-surface-location",
    id: engine.id,
    change: "redirect",
    location: { kind: "http", url: "https://example.test/away" },
  });
  expect(view.address.get()).toBe("https://example.test/away");
  expect(view.editAddress()).toBe("https://example.test/away");
  view.dispose();
});
