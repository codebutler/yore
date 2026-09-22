import { expect, test } from "bun:test";
import { signal } from "../../../sdk/gui/reactive.ts";
import type { Slide, SlideTextEdit } from "../../../sdk/gui/toolkit.ts";
import { slideObjectSurfaceId } from "./slide-adapter.ts";
import { createSlideDriver, type SlideEntry, type SlideWin } from "./slide-window.ts";
import type { SlideDesignView } from "./slide-design-view.ts";
import type { SlideStack } from "./slide-types.ts";
import type { SlideViewHandle } from "./view.ts";

// The real surface commits an open editor when it flushes. This stand-in
// does that one thing, so the test can see which card receives the text.
function chainHost(): Slide {
  const host: Record<string, () => Record<string, unknown>> = {};
  const chain = () => host;
  for (const name of [
    "onSelectionChange",
    "onObjectChange",
    "onImageRequest",
    "onObjectEditRequest",
    "onTextEdit",
    "onPaintChange",
    "onPlayLink",
    "onPlayNavigation",
    "onPlayStop",
    "onHistory",
    "document",
    "activeCard",
    "layer",
    "mode",
    "tool",
    "paintTool",
    "paintColor",
    "paintSize",
    "selection",
    "editable",
    "blur",
  ]) {
    host[name] = chain;
  }
  return host as unknown as Slide;
}

function authorDouble(stack: () => SlideStack) {
  const selection = signal<string[]>([]);
  let activate: ((id: string) => void) | null = null;
  let textEdited: ((layer: "card" | "background", edit: SlideTextEdit) => void) | null = null;
  const surface = {
    onChange() {
      return surface;
    },
    onActivate(fn: (id: string) => void) {
      activate = fn;
      return surface;
    },
    onDismiss() {
      return surface;
    },
    flush() {
      textEdited?.("card", {
        layer: "card",
        id: "text",
        text: "Hello!",
        runs: [{ text: "Hello!" }],
      });
    },
    own() {},
  };
  const author = {
    surface,
    selection,
    update() {},
    onTextEdit(fn: (layer: "card" | "background", edit: SlideTextEdit) => void) {
      textEdited = fn;
    },
    onPaintChange() {},
  };
  return {
    author: author as unknown as SlideDesignView,
    beginEdit() {
      const current = stack();
      const card = current.cards[current.current];
      const index = card.objects.findIndex((object) => object.id === "text");
      activate?.(slideObjectSurfaceId("card", index, "text"));
    },
  };
}

function entryFor(stack: SlideStack, author: SlideDesignView): SlideEntry {
  const view = {
    author,
    root: { onKey() {} },
    paintColorHost: { child() {} },
    setActiveTool() {},
    setActivePaintTool() {},
    setPaintActive() {},
    setPlayActive() {},
    setBgActive() {},
    setCardLabel() {},
    setLayerChip() {},
    stageHost: {},
  } as unknown as SlideViewHandle;
  return {
    win: {
      frame: () => ({ width: 640, height: 400 }),
      setGeometry() {},
      sizeToContent() {},
    } as unknown as SlideWin,
    view,
    driver: null,
    id: null,
    path: "/Nope/deck.slide",
    stack,
    saveTimer: null,
    editLayer: "card",
    isPeer: false,
    history: null,
    shareMod: null,
    shareInfo: null,
    unfollow: null,
    goto: () => {},
    playState: null,
  };
}

function deck(): SlideStack {
  return {
    version: 2,
    width: 640,
    height: 400,
    current: 0,
    backgrounds: [{ id: "bg", objects: [] }],
    cards: [
      {
        id: "card-one",
        bgId: "bg",
        objects: [{ id: "text", kind: "text", x: 1, y: 2, w: 80, h: 24, content: "Hello" }],
      },
    ],
  };
}

async function editingDriver() {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = authorDouble(() => entry.stack!);
  entry.view = {
    ...entry.view,
    author: author.author,
  } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  author.beginEdit();
  return { entry, driver };
}

test("a new card commits the open text edit onto the card that was being typed", async () => {
  const { entry, driver } = await editingDriver();
  driver.newCard();
  const stack = entry.stack!;
  expect(stack.cards[0].objects[0].content).toBe("Hello!");
  expect(stack.current).toBe(1);
  expect(stack.cards[1].objects).toEqual([]);
});

test("duplicating a card commits the open text edit onto the source card", async () => {
  const { entry, driver } = await editingDriver();
  driver.duplicateCard();
  const stack = entry.stack!;
  expect(stack.cards[0].objects[0].content).toBe("Hello!");
  expect(stack.cards[0].objects[0].id).toBe("text");
  expect(stack.current).toBe(1);
  expect(stack.cards[1].objects[0].id).not.toBe("text");
  expect(stack.cards[1].objects[0].content).toBe("Hello!");
});

test("play commits the open text edit before the author surface is hidden", async () => {
  const { entry, driver } = await editingDriver();
  driver.startPlay();
  expect(entry.stack!.cards[0].objects[0].content).toBe("Hello!");
  expect(entry.playState).toBeTruthy();
  entry.playState?.stop();
  expect(entry.playState).toBeNull();
  expect(entry.stack!.cards[0].objects[0].content).toBe("Hello!");
});

test("a collab replace keeps the remote card after the local edit is finished", async () => {
  const { entry, driver } = await editingDriver();
  entry.endText?.();
  expect(entry.stack!.cards[0].objects[0].content).toBe("Hello!");
  entry.stack = deck();
  entry.stack.cards[0].objects[0].content = "Remote";
  await driver.applyCollab();
  expect(entry.stack.cards[0].objects[0].content).toBe("Remote");
});

test("a collab replace keeps an open edit when the object survives", async () => {
  const { entry, driver } = await editingDriver();
  entry.stack = deck();
  entry.stack.cards[0].objects[0].content = "Remote";
  await driver.applyCollab();
  expect(entry.stack.cards[0].objects[0].content).toBe("Hello!");
});

test("a collab replace drops an open edit when the object is gone", async () => {
  const { entry, driver } = await editingDriver();
  entry.stack = deck();
  entry.stack.cards[0].objects = [];
  await driver.applyCollab();
  expect(entry.stack.cards[0].objects).toEqual([]);
});

test("undo keeps the selection when the object is still there", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = authorDouble(() => entry.stack!);
  entry.view = { ...entry.view, author: author.author } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  entry.history!.sync();
  const kept = slideObjectSurfaceId("card", 0, "text");
  author.author.selection.set([kept]);
  entry.stack.cards[0].objects[0].x = 30;
  entry.history!.commit();
  expect(entry.history!.undo()).toBe(true);
  expect(entry.stack.cards[0].objects[0].x).toBe(1);
  expect(author.author.selection.get()).toEqual([kept]);
});
