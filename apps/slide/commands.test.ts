import { createSlideDriver, type SlideEntry } from "./slide-window.ts";
import {
  recordingEnvironment,
  recordingWindowEnvironment,
} from "../../sdk/gui/test-environment.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Window, type Widget } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import { buildSlideView, type SlideViewOpts } from "./view.ts";

function recordingWindow(renderer = new RecordingRenderer()): Window {
  const root = new Window({ frame: { name: "slide-commands", noResize: true } });
  const mounted = root.mount(renderer, "slide-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function opts(calls: string[] = [], over: Partial<SlideViewOpts> = {}): SlideViewOpts {
  const record = (name: string) => () => void calls.push(name);
  return {
    onToolPick() {},
    onClipart() {},
    onBgToggle: record("bg"),
    onNewCard: record("new-card"),
    onNewBg: record("new-bg"),
    onDuplicateCard: record("duplicate-card"),
    onDeleteCard: record("delete-card"),
    onPrint: record("print"),
    onShare: record("share"),
    canShare: true,
    onPlay: record("play"),
    onPresent: record("present"),
    onPlayStop() {},
    onPrev() {},
    onNext() {},
    onCardLabelClick() {},
    onPaintToolPick() {},
    onPaintSize() {},
    onShareStatusClick() {},
    ...over,
  };
}

const IDS = [
  "slide.edit-background",
  "slide.new-card",
  "slide.new-background",
  "slide.duplicate-card",
  "slide.delete-card",
  "slide.card",
  "slide.play",
  "slide.present",
  "slide.print",
  "slide.share",
];

/** Whether the window's frame draws a toolbar slot now (the slot is the frame's
 *  `WindowToolbar` child; there is no public accessor for it). */
function slotShown(win: Window): boolean {
  return windowFrameNode(win).childNodes.some(
    (child) =>
      child.constructor.name === "WindowToolbar" && !(child as unknown as Widget).isHidden(),
  );
}

function press(renderer: RecordingRenderer, id: number, key: string, shift = false) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    key,
    code: `Key${key.toUpperCase()}`,
    modifiers: { shift, ctrl: true, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
}

test("Slide declares its commands, a title list and the default toolbar", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual(["slide.print", "slide.card", "separator", "slide.share"]);
  expect(win.toolbarEntries()).toEqual([
    "slide.edit-background",
    "separator",
    "slide.new-card",
    "slide.new-background",
    "slide.delete-card",
    "separator",
    "slide.play",
    "slide.present",
  ]);
  expect(win.command("slide.edit-background")?.getIcon()).toBe("section-copy");
  expect(win.command("slide.new-card")?.getIcon()).toBe("plus");
  expect(win.command("slide.new-background")?.getIcon()).toBe("section-plus");
  expect(win.command("slide.delete-card")?.getIcon()).toBe("trash");
  expect(win.command("slide.duplicate-card")?.getIcon()).toBe("copy");
  // One glyph, one meaning: no two Slide commands share an icon.
  const icons = win
    .commands()
    .map((c) => c.getIcon())
    .filter((icon): icon is string => icon !== null && icon !== "");
  expect(new Set(icons).size).toBe(icons.length);
  expect(win.command("slide.play")?.getIcon()).toBe("play");
  expect(win.command("slide.present")?.getIcon()).toBe("expand");
  expect(win.command("slide.print")?.getIcon()).toBe("printer");
  expect(win.command("slide.share")?.getIcon()).toBe("handshake");
  expect(win.command("slide.new-card")?.getGroup()).toBe("Card");
  expect(win.command("slide.play")?.getGroup()).toBe("Show");
  expect(win.command("slide.print")?.getGroup()).toBe("File");
  expect(win.command("slide.share")?.getGroup()).toBe("Share");
  expect(win.command("slide.duplicate-card")?.getShortcuts()).toEqual(["mod+d"]);
  expect(win.command("slide.print")?.getShortcuts()).toEqual(["mod+p"]);
});

test("slide.card is a submenu of the Card commands", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const card = requiredFixtureValue(
    view.root.command("slide.card"),
    'slide.card is a submenu of the Card commands requires view.root.command("slide.card")',
  );
  expect(card.getChildren().map((c) => c.id)).toEqual([
    "slide.new-card",
    "slide.duplicate-card",
    "slide.delete-card",
  ]);
});

test("the titlebar menu rows are gone from the document config", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).not.toContain("extraMenuItems");
  expect(source).not.toContain("titleMenu");
});

test("play hides the slot and stop restores it", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  expect(slotShown(win)).toBe(true);
  view.setPlayActive(true);
  expect(slotShown(win)).toBe(false);
  // Hiding is not the user's choice, and the commands still have their chords.
  expect(win.toolbarHidden()).toBe(false);
  view.setPlayActive(false);
  expect(slotShown(win)).toBe(true);
});

test("the authoring gate disables the Card commands, not Play or Print", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const win = view.root;
  view.setAuthoringEnabled(false);
  for (const id of [
    "slide.new-card",
    "slide.new-background",
    "slide.duplicate-card",
    "slide.delete-card",
  ])
    expect(win.command(id)?.isEnabled()).toBe(false);
  for (const id of ["slide.play", "slide.present", "slide.print", "slide.edit-background"])
    expect(win.command(id)?.isEnabled()).toBe(true);
  view.setAuthoringEnabled(true);
  expect(win.command("slide.new-card")?.isEnabled()).toBe(true);
});

test("Delete Card is off on a one-card stack and on while the gate is closed", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const command = requiredFixtureValue(
    view.root.command("slide.delete-card"),
    'Delete Card is off on a one-card stack and on while the gate is closed requires view.root.command("slide.delete-card")',
  );
  // A fresh view has one card.
  expect(command.isEnabled()).toBe(false);
  view.setCardCount(2);
  expect(command.isEnabled()).toBe(true);
  view.setAuthoringEnabled(false);
  expect(command.isEnabled()).toBe(false);
  view.setAuthoringEnabled(true);
  view.setCardCount(1);
  expect(command.isEnabled()).toBe(false);
});

test("Edit Background is a toggle checked from the background view", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const command = requiredFixtureValue(
    view.root.command("slide.edit-background"),
    'Edit Background is a toggle checked from the background view requires view.root.command("slide.edit-background")',
  );
  expect(command.isChecked()).toBe(false);
  view.setBgActive(true);
  expect(command.isChecked()).toBe(true);
});

test("each command dispatches to the app", () => {
  const calls: string[] = [];
  const { handle: view } = buildSlideView(recordingWindow(), opts(calls));
  view.setCardCount(2);
  for (const id of IDS.filter((id) => id !== "slide.card")) view.root.command(id)?.run();
  expect(calls).toEqual([
    "bg",
    "new-card",
    "new-bg",
    "duplicate-card",
    "delete-card",
    "play",
    "present",
    "print",
    "share",
  ]);
});

test("Ctrl/Cmd+D and Ctrl/Cmd+P each run their command once", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const { handle: view } = buildSlideView(recordingWindow(renderer), opts(calls));
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual(["duplicate-card"]);
  calls.length = 0;
  press(renderer, view.stageHost.id, "p");
  expect(calls).toEqual(["print"]);
});

test("the chord does nothing while the authoring gate is closed", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const { handle: view } = buildSlideView(recordingWindow(renderer), opts(calls));
  view.setAuthoringEnabled(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual([]);
});

test("the YoreLink command follows whether the stack is shared", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts());
  const share = requiredFixtureValue(
    view.root.command("slide.share"),
    'the YoreLink command follows whether the stack is shared requires view.root.command("slide.share")',
  );
  expect(share.getLabel()).toBe("YoreLink…");
  view.setSharing(true);
  expect(share.getLabel()).toBe("Stop YoreLink");
  view.setSharing(false);
  expect(share.getLabel()).toBe("YoreLink…");
});

test("a joining peer's window has the same commands but no YoreLink one, and no doc.*", () => {
  const { handle: view } = buildSlideView(recordingWindow(), opts([], { canShare: false }));
  const win = view.root;
  expect(win.command("slide.share")).toBeNull();
  expect(win.commands().some((c) => c.id.startsWith("doc."))).toBe(false);
  expect(win.getTitleCommands()).toEqual(["slide.print", "slide.card"]);
  expect(win.command("slide.play")).toBeDefined();
});

test("while a card's text is edited, Ctrl/Cmd+D stays with the text", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const { handle: view } = buildSlideView(recordingWindow(renderer), opts(calls));
  view.setEditingText(true);
  expect(view.root.command("slide.duplicate-card")?.isEnabled()).toBe(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual([]);
  view.setEditingText(false);
  press(renderer, view.stageHost.id, "d");
  expect(calls).toEqual(["duplicate-card"]);
});

test("Delete Card keeps its pending confirmation and failure owned by the command button", async () => {
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "slide-delete-retirement" } });
  host.environment.mount(window);
  let reject!: (error: Error) => void;
  const confirmation = new Promise<void>((_resolve, fail) => {
    reject = fail;
  });
  const calls: string[] = [];
  const { handle: view } = buildSlideView(
    window,
    opts([], {
      onDeleteCard: () => {
        calls.push("confirm");
        return confirmation;
      },
    }),
  );
  view.setCardCount(2);
  const button = requiredFixtureValue(
    window.command("slide.delete-card"),
    "Slide declares its delete command",
  ).toolButton();
  window.child(button);
  window.flush();
  try {
    host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 0,
      clientY: 0,
      clickCount: 1,
      pointerType: "mouse",
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(calls).toEqual(["confirm"]);
    let finished = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    window.dispose();
    const failure = new Error("delete confirmation failed");
    reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    window.dispose();
    host.environment.dispose();
  }
});

for (const mode of ["play", "present"] as const) {
  test(`closing ${mode} drains its late unused script session without creating a VM`, async () => {
    // Cache the module, while leaving its lazily created VMs untouched. This
    // exercises the controller's actual pending-import receipt even when hot.
    await import("./script.ts");
    const host = recordingWindowEnvironment(800, 540);
    const window = new Window({ frame: { name: `slide-${mode}-retirement` } });
    host.environment.mount(window);
    const { handle: view } = buildSlideView(window, opts());
    const entry: SlideEntry = {
      win: window,
      view,
      driver: null,
      id: null,
      path: null,
      stack: null,
      saveTimer: null,
      editLayer: "card",
      isPeer: true,
      history: null,
      shareMod: null,
      shareInfo: null,
      unfollow: null,
      goto() {},
      playState: null,
    };
    const driver = createSlideDriver(view.stageHost, entry);
    entry.driver = driver;
    try {
      await driver.ready;
      windowSystem(window).reveal(false);
      window.setVisibility(true).activate();
      window.flush();
      // This recording fixture supplies a fitted card's layout rectangle;
      // the test exercises script retirement, not a rendered geometry oracle.
      const stack = requiredFixtureValue(entry.stack, "the peer driver initialized its stack");
      const command = host.renderer.command.bind(host.renderer);
      host.renderer.command = (tree, operation) => {
        if (operation.type === "measure-layout" && operation.id === view.stageHost.id)
          return {
            type: "rect",
            rect: {
              left: 0,
              top: 0,
              right: stack.width,
              bottom: stack.height,
              width: stack.width,
              height: stack.height,
            },
          };
        return command(tree, operation);
      };
      if (mode === "play") driver.startPlay();
      else driver.startPresentation();
      const disposal = driver.disposeScripts();
      expect(driver.disposeScripts()).toBe(disposal);
      expect(entry.playState).toBeNull();
      let finished = false;
      const waiting = disposal.then(() => {
        finished = true;
      });
      await Promise.resolve();
      expect(finished).toBe(false);
      await waiting;
      expect(finished).toBe(true);
      expect(entry.id).toBeNull();
      expect(entry.path).toBeNull();
    } finally {
      await driver.disposeScripts();
      window.dispose();
      host.environment.dispose();
    }
  });
}

test("script retirement publishes its receipt before reentrant view failure", async () => {
  await import("./script.ts");
  const host = recordingEnvironment();
  const window = new Window({ frame: { name: "slide-retirement-reentry" } });
  host.environment.mount(window);
  const { handle: view } = buildSlideView(window, opts());
  const entry: SlideEntry = {
    win: window,
    view,
    driver: null,
    id: null,
    path: null,
    stack: null,
    saveTimer: null,
    editLayer: "card",
    isPeer: true,
    history: null,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    goto() {},
    playState: null,
  };
  const driver = createSlideDriver(view.stageHost, entry);
  entry.driver = driver;
  const original = view.setAuthoringEnabled.bind(view);
  const nested: Promise<void>[] = [];
  const failure = new Error("view stopped during retirement");
  try {
    await driver.ready;
    driver.startPresentation();
    view.setAuthoringEnabled = (enabled) => {
      original(enabled);
      nested.push(driver.disposeScripts());
      throw failure;
    };
    const disposal = driver.disposeScripts();
    expect(nested.at(0)).toBe(disposal);
    expect(driver.disposeScripts()).toBe(disposal);
    expect(
      await disposal.then(
        () => null,
        (error: unknown) => error,
      ),
    ).toBe(failure);
  } finally {
    view.setAuthoringEnabled = original;
    await driver.disposeScripts().catch(() => {});
    window.dispose();
    host.environment.dispose();
  }
});
