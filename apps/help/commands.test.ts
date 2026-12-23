import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { setUrlsWorkerTransport } from "../../sdk/system/urls/internal/transport.ts";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window, MarkdownView } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { buildHelpView } from "./view.ts";

// The Location field measures its crumbs to keep the last one in view;
// answer every measurement with an empty box.
class MeasuringRenderer extends RecordingRenderer {
  override command(...args: Parameters<RecordingRenderer["command"]>) {
    const result = super.command(...args);
    if (args[1].type !== "measure" || result.type !== "none") return result;
    return {
      type: "rect" as const,
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    };
  }
}

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "help-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new MeasuringRenderer(), "help-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function build() {
  const win = recordingWindow();
  const view = buildHelpView(win, { readText: () => fixturePromise(() => "") });
  return { win, view };
}

test("Help declares its commands, an empty title list and the old toolbar as default", () => {
  const { win, view } = build();
  const spec: Array<[string, string, string[]]> = [
    ["help.back", "Back", ["mod+["]],
    ["help.forward", "Forward", ["mod+]"]],
    ["help.home", "Home", ["mod+shift+h"]],
    ["help.language-typescript", "TypeScript", []],
    ["help.language-wren", "Wren", []],
  ];
  for (const [id, label, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Help declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getShortcuts()]).toEqual([id, label, chords]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "help.back",
    "help.forward",
    "help.home",
    "help.locator",
    "help.language",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["help.locator", "help.language"]);
  // One command per chord; Alt chords stay out of the Index and Search fields.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect(chord.startsWith("alt+")).toBe(false);
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  view.dispose();
});

test("Back and Forward start disabled; Home is always available", () => {
  const { win, view } = build();
  expect(
    requiredFixtureValue(
      win.command("help.back"),
      'Back and Forward start disabled; Home is always available requires win.command("help.back")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("help.forward"),
      'Back and Forward start disabled; Home is always available requires win.command("help.forward")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("help.home"),
      'Back and Forward start disabled; Home is always available requires win.command("help.home")',
    ).isEnabled(),
  ).toBe(true);
  view.dispose();
});

test("the language switch and commands are offered on the Reference's pages only", async () => {
  const { win, view } = build();
  const item = () =>
    requiredFixtureValue(
      win.toolbarItems().find((i) => i.id === "help.language"),
      'the language switch and commands are offered on the Reference\'s pages only requires win.toolbarItems().find((i) => i.id === "help.language")',
    );
  const ts = requiredFixtureValue(
    win.command("help.language-typescript"),
    'the language switch and commands are offered on the Reference\'s pages only requires win.command("help.language-typescript")',
  );
  await view.navigate("welcome");
  expect([item().getContent(), ts.isEnabled()]).toEqual([null, false]);
  await view.navigate("ref");
  const shown = item().getContent();
  expect([shown === null, ts.isEnabled()]).toEqual([false, true]);
  // Another Reference page keeps the same switch.
  await view.navigate("ref:system/files");
  expect(item().getContent()).toBe(shown);
  await view.navigate("welcome");
  expect([item().getContent(), ts.isEnabled()]).toEqual([null, false]);
  view.dispose();
});

test("the language commands are radios that follow and set the reference language", async () => {
  const { win, view } = build();
  const ts = requiredFixtureValue(
    win.command("help.language-typescript"),
    'the language commands are radios that follow and set the reference language requires win.command("help.language-typescript")',
  );
  const wren = requiredFixtureValue(
    win.command("help.language-wren"),
    'the language commands are radios that follow and set the reference language requires win.command("help.language-wren")',
  );
  expect([ts.getIndicator(), wren.getIndicator()]).toEqual(["radio", "radio"]);
  expect([ts.isChecked(), wren.isChecked()]).toEqual([true, false]);
  await view.navigate("ref");
  wren.run();
  expect([ts.isChecked(), wren.isChecked()]).toEqual([false, true]);
  ts.run();
  expect([ts.isChecked(), wren.isChecked()]).toEqual([true, false]);
  view.dispose();
});

function findArticle(node: WidgetNode): MarkdownView | null {
  if (node instanceof MarkdownView) return node;
  for (const child of node.childNodes) {
    const article = findArticle(child);
    if (article) return article;
  }
  return null;
}

test("a pending catalog cannot republish a Help view after disposal", async () => {
  const host = recordingEnvironment();
  let release = (_bytes: Uint8Array<ArrayBuffer>): void => {
    throw new Error("executor missing");
  };
  const bytes = new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
    release = resolve;
  });
  const read = spyOn(host.environment.services.assets, "read").mockReturnValue(bytes);
  const win = new Window();
  host.environment.mount(win);
  const view = buildHelpView(win, { readText: () => fixturePromise(() => "") });
  try {
    const navigation = view.navigate("welcome");
    expect(read).toHaveBeenCalledWith("apps/help/sdk-index.json");
    view.dispose();
    win.dispose();
    const batches = host.renderer.batches.length;
    release(new TextEncoder().encode(JSON.stringify({ version: 2, areas: [] })));
    await navigation;
    await Promise.resolve();
    expect(host.renderer.batches).toHaveLength(batches);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    read.mockRestore();
    view.dispose();
    win.dispose();
    host.environment.dispose();
  }
});

test("article links retain native work when the browser closes Help during the callback", async () => {
  const host = recordingEnvironment();
  // This test needs the environment's retirement owner and the same empty
  // geometry supplied by MeasuringRenderer in the other Help fixtures.
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (...args) => {
    const result = command(...args);
    if (args[1].type !== "measure" || result.type !== "none") return result;
    return {
      type: "rect",
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    };
  };
  const win = new Window();
  host.environment.mount(win);
  const view = buildHelpView(win, { readText: () => fixturePromise(() => "") });
  let rejectOperation = (_error: unknown): void => {
    throw new Error("executor missing");
  };
  const operation = new Promise<boolean>((_resolve, reject) => {
    rejectOperation = reject;
  });
  const calls: string[] = [];
  const release = setUrlsWorkerTransport({
    dispatchUrl: () => Promise.reject(new Error("a web link is not routed inside")),
    openLinkUrl: () => Promise.reject(new Error("a web link is not routed inside")),
    openWebUrl(url) {
      calls.push(url);
      view.dispose();
      win.dispose();
      return operation;
    },
  });
  try {
    const article = requiredFixtureValue(findArticle(win), "Help article");
    host.renderer.emit({ type: "link", id: article.id, href: "https://example.test/help" });
    await Promise.resolve();
    expect(calls).toEqual(["https://example.test/help"]);
    let settled = false;
    const retirement = host.environment.retirement.settled();
    const observe = retirement.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    const failure = new Error("The browser failed");
    rejectOperation(failure);
    try {
      await retirement;
      throw new Error("retirement should fail");
    } catch (error) {
      expect(error).toBe(failure);
    }
    await observe;
  } finally {
    release();
    view.dispose();
    win.dispose();
    host.environment.dispose();
  }
});
