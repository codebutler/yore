import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { beforeEach as beforeFilesTest, afterEach as afterFilesTest } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
let releaseFiles = () => {};
let fixtureVfs: ReturnType<typeof createNativeVfs>;
let fixtureDirectory: string;
beforeFilesTest(async () => {
  fixtureDirectory = await mkdtemp(join(tmpdir(), "yore-bound-files-test-"));
  fixtureVfs = createNativeVfs({ rootDirectory: fixtureDirectory, catalog: {} });
  await fixtureVfs.init();
  releaseFiles = bindFileSystem({
    ...applicationVfs(fixtureVfs),
    invalidate: fixtureVfs.invalidate,
  });
});
afterFilesTest(async () => {
  releaseFiles();
  await fixtureVfs.dispose();
  await rm(fixtureDirectory, { recursive: true, force: true });
});
import { expect, test } from "bun:test";
import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  areChangesSaved,
  noteChange,
  noteChangesSaved,
} from "../../sdk/system/documents/internal/unsaved-changes.ts";
import type {
  ArtboardResize,
  DesignChange,
  EditOperation,
  Slide,
  SlideTextEdit,
} from "../../sdk/gui/toolkit.ts";
import { slideObjectSurfaceId } from "./slide-adapter.ts";
import {
  createSlideDriver,
  jumpMenuItems,
  type SlideEntry,
  type SlideWin,
} from "./slide-window.ts";
import type { Menu } from "../../sdk/gui/toolkit.ts";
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
    "startPresentation",
    "stopPresentation",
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
  const edit: {
    operations: ReadSignal<readonly EditOperation[]> | null;
    run: ((operation: EditOperation) => void) | null;
  } = { operations: null, run: null };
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
    onGesture() {
      return surface;
    },
    onContextMenu() {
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
    onTextContextMenu() {},
    onPaintChange() {},
    onStackResize() {},
    answerEditCommands(
      operations: ReadSignal<readonly EditOperation[]>,
      run: (operation: EditOperation) => void,
    ) {
      edit.operations = operations;
      edit.run = run;
    },
  };
  return {
    author: author as unknown as SlideDesignView,
    edit,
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
    setCardCount() {},
    setLayerChip() {},
    setSizeReadout() {},
    setAuthoringEnabled() {},
    setEditingText() {},
    setBanner() {},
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
  const author = authorDouble(() =>
    requiredFixtureValue(entry.stack, "apps/slide/slide-window.test.ts requires entry.stack"),
  );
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
  const stack = requiredFixtureValue(
    entry.stack,
    "a new card commits the open text edit onto the card that was being typed requires entry.stack",
  );
  expect(stack.cards[0].objects[0].content).toBe("Hello!");
  expect(stack.current).toBe(1);
  expect(stack.cards[1].objects).toEqual([]);
});

test("the view hears when a card's text is being edited, and when it stops", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = authorDouble(() =>
    requiredFixtureValue(
      entry.stack,
      "the view hears when a card's text is being edited, and when it stops requires entry.stack",
    ),
  );
  const editing: boolean[] = [];
  entry.view = {
    ...entry.view,
    author: author.author,
    setEditingText: (on: boolean) => void editing.push(on),
  } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  author.beginEdit();
  expect(editing.at(-1)).toBe(true);
  entry.endText?.();
  expect(editing.at(-1)).toBe(false);
});

test("duplicating a card commits the open text edit onto the source card", async () => {
  const { entry, driver } = await editingDriver();
  driver.duplicateCard();
  const stack = requiredFixtureValue(
    entry.stack,
    "duplicating a card commits the open text edit onto the source card requires entry.stack",
  );
  expect(stack.cards[0].objects[0].content).toBe("Hello!");
  expect(stack.cards[0].objects[0].id).toBe("text");
  expect(stack.current).toBe(1);
  expect(stack.cards[1].objects[0].id).not.toBe("text");
  expect(stack.cards[1].objects[0].content).toBe("Hello!");
});

test("play commits the open text edit before the author surface is hidden", async () => {
  const { entry, driver } = await editingDriver();
  driver.startPlay();
  expect(
    requiredFixtureValue(
      entry.stack,
      "play commits the open text edit before the author surface is hidden requires entry.stack",
    ).cards[0].objects[0].content,
  ).toBe("Hello!");
  expect(entry.playState).toBeTruthy();
  entry.playState?.stop();
  expect(entry.playState).toBeNull();
  expect(
    requiredFixtureValue(
      entry.stack,
      "play commits the open text edit before the author surface is hidden requires entry.stack",
    ).cards[0].objects[0].content,
  ).toBe("Hello!");
});

test("Play and Present turn the history off so Undo cannot rewrite the hidden deck", async () => {
  const { entry, driver } = await editingDriver();
  const gate: boolean[] = [];
  entry.view.setAuthoringEnabled = (enabled: boolean) => void gate.push(enabled);
  entry.endText?.();
  requiredFixtureValue(
    entry.stack,
    "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.stack",
  ).cards[0].objects[0].x = 30;
  requiredFixtureValue(
    entry.history,
    "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
  ).commit();
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).canUndo(),
  ).toBe(true);
  let notified = 0;
  requiredFixtureValue(
    entry.history,
    "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
  ).subscribe(() => void notified++);

  driver.startPlay();
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).canUndo(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).undo(),
  ).toBe(false);
  expect(notified).toBeGreaterThan(0);
  entry.playState?.stop();
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).canUndo(),
  ).toBe(true);

  notified = 0;
  gate.length = 0;
  driver.startPresentation();
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).canUndo(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).undo(),
  ).toBe(false);
  expect(notified).toBeGreaterThan(0);
  // The Card commands are off under the fullscreen Present.
  expect(gate.at(-1)).toBe(false);
  driver.stopPresentation();
  expect(
    requiredFixtureValue(
      entry.history,
      "Play and Present turn the history off so Undo cannot rewrite the hidden deck requires entry.history",
    ).canUndo(),
  ).toBe(true);
  expect(gate.at(-1)).toBe(true);
});

test("a collab replace keeps the remote card after the local edit is finished", async () => {
  const { entry, driver } = await editingDriver();
  entry.endText?.();
  expect(
    requiredFixtureValue(
      entry.stack,
      "a collab replace keeps the remote card after the local edit is finished requires entry.stack",
    ).cards[0].objects[0].content,
  ).toBe("Hello!");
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
  const author = authorDouble(() =>
    requiredFixtureValue(
      entry.stack,
      "undo keeps the selection when the object is still there requires entry.stack",
    ),
  );
  entry.view = { ...entry.view, author: author.author } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  requiredFixtureValue(
    entry.history,
    "undo keeps the selection when the object is still there requires entry.history",
  ).sync();
  const kept = slideObjectSurfaceId("card", 0, "text");
  author.author.selection.set([kept]);
  entry.stack.cards[0].objects[0].x = 30;
  requiredFixtureValue(
    entry.history,
    "undo keeps the selection when the object is still there requires entry.history",
  ).commit();
  expect(
    requiredFixtureValue(
      entry.history,
      "undo keeps the selection when the object is still there requires entry.history",
    ).undo(),
  ).toBe(true);
  expect(entry.stack.cards[0].objects[0].x).toBe(1);
  expect(author.author.selection.get()).toEqual([kept]);
});

test("the author surface answers Undo and Redo through the one history", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = authorDouble(() =>
    requiredFixtureValue(
      entry.stack,
      "the author surface answers Undo and Redo through the one history requires entry.stack",
    ),
  );
  entry.view = { ...entry.view, author: author.author } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  requiredFixtureValue(
    entry.history,
    "the author surface answers Undo and Redo through the one history requires entry.history",
  ).sync();
  const { operations, run } = author.edit;
  expect(
    requiredFixtureValue(
      operations,
      "the author surface answers Undo and Redo through the one history requires operations",
    ).get(),
  ).toEqual([]);
  entry.stack.cards[0].objects[0].x = 30;
  requiredFixtureValue(
    entry.history,
    "the author surface answers Undo and Redo through the one history requires entry.history",
  ).commit();
  expect(
    requiredFixtureValue(
      operations,
      "the author surface answers Undo and Redo through the one history requires operations",
    ).get(),
  ).toEqual(["undo"]);
  requiredFixtureValue(
    run,
    "the author surface answers Undo and Redo through the one history requires run",
  )("undo");
  expect(entry.stack.cards[0].objects[0].x).toBe(1);
  expect(
    requiredFixtureValue(
      operations,
      "the author surface answers Undo and Redo through the one history requires operations",
    ).get(),
  ).toEqual(["redo"]);
  requiredFixtureValue(
    run,
    "the author surface answers Undo and Redo through the one history requires run",
  )("redo");
  expect(entry.stack.cards[0].objects[0].x).toBe(30);
  // A read-only peer offers nothing and a stray command does nothing.
  driver.setAuthorEditable(false);
  expect(
    requiredFixtureValue(
      operations,
      "the author surface answers Undo and Redo through the one history requires operations",
    ).get(),
  ).toEqual([]);
  requiredFixtureValue(
    run,
    "the author surface answers Undo and Redo through the one history requires run",
  )("undo");
  expect(entry.stack.cards[0].objects[0].x).toBe(30);
});

function recordingAuthor() {
  const selection = signal<string[]>([]);
  let onChange: ((change: DesignChange) => void) | null = null;
  let onResize: ((change: ArtboardResize) => void) | null = null;
  const updates: {
    tool: { kind: string; token?: string; id?: string };
    items: { kind?: string; locked?: boolean }[];
    size: { width: number; height: number };
    resizable: boolean;
  }[] = [];
  const surface = {
    onChange(fn: (change: DesignChange) => void) {
      onChange = fn;
      return surface;
    },
    onActivate() {
      return surface;
    },
    onDismiss() {
      return surface;
    },
    onGesture() {
      return surface;
    },
    onContextMenu() {
      return surface;
    },
    flush() {},
    own() {},
  };
  let editOperations: ReadSignal<readonly EditOperation[]> | null = null;
  const author = {
    surface,
    selection,
    update(value: (typeof updates)[number]) {
      updates.push(value);
    },
    onTextEdit() {},
    onTextContextMenu() {},
    onPaintChange() {},
    onStackResize(fn: (change: ArtboardResize) => void) {
      onResize = fn;
    },
    answerEditCommands(operations: ReadSignal<readonly EditOperation[]>) {
      editOperations = operations;
    },
  };
  return {
    author: author as unknown as SlideDesignView,
    updates,
    editOperations: () => editOperations?.get() ?? [],
    resize(change: ArtboardResize) {
      onResize?.(change);
    },
    emit(change: DesignChange) {
      onChange?.(change);
    },
  };
}

test("a peer cannot author until a verified host is connected", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  entry.isPeer = true;
  const author = recordingAuthor();
  const enabled: boolean[] = [];
  entry.view = {
    ...entry.view,
    author: author.author,
    setAuthoringEnabled(value: boolean) {
      enabled.push(value);
    },
  } as SlideViewHandle;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  // ready installs an empty stack for a peer. Put the deck in after that,
  // then sync once so the surface sees the object the move tries to drag.
  entry.stack = deck();
  driver.gotoCard(0);
  const locked = requiredFixtureValue(
    author.updates.at(-1),
    "a peer cannot author until a verified host is connected requires author.updates.at(-1)",
  );
  expect(locked.tool).toEqual({ kind: "pointer" });
  expect(locked.items.filter((item) => item.kind === "object").every((item) => item.locked)).toBe(
    true,
  );
  expect(enabled.at(-1)).toBe(false);

  driver.setTool("text");
  driver.newCard();
  expect(entry.stack.cards).toHaveLength(1);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "a peer cannot author until a verified host is connected requires author.updates.at(-1)",
    ).tool,
  ).toEqual({ kind: "pointer" });

  const objectId = slideObjectSurfaceId("card", 0, "text");
  author.emit({ type: "move", ids: [objectId], dx: 15, dy: 4 });
  expect(entry.stack.cards[0].objects[0].x).toBe(1);

  driver.setAuthorEditable(true);
  expect(enabled.at(-1)).toBe(true);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "a peer cannot author until a verified host is connected requires author.updates .at(-1)",
    )
      .items.filter((item) => item.kind === "object")
      .every((item) => item.locked !== true),
  ).toBe(true);
  driver.setTool("shape");
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "a peer cannot author until a verified host is connected requires author.updates.at(-1)",
    ).tool,
  ).toEqual({ kind: "create", token: "shape" });
  author.emit({ type: "move", ids: [objectId], dx: 15, dy: 0 });
  expect(entry.stack.cards[0].objects[0].x).toBe(16);

  driver.setAuthorEditable(false);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "a peer cannot author until a verified host is connected requires author.updates.at(-1)",
    ).tool,
  ).toEqual({ kind: "pointer" });
  driver.setTool("text");
  expect(entry.stack.cards).toHaveLength(1);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "a peer cannot author until a verified host is connected requires author.updates.at(-1)",
    ).tool,
  ).toEqual({ kind: "pointer" });
});

test("the stack-size handles resize the stack once, on commit, for authors only", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = recordingAuthor();
  const readouts: (string | null)[] = [];
  let pushes = 0;
  let sharing = true;
  entry.view = {
    ...entry.view,
    author: author.author,
    setSizeReadout(text: string | null) {
      readouts.push(text);
    },
  } as SlideViewHandle;
  entry.shareMod = {
    isSharing: () => sharing,
    pushLocal: () => {
      pushes++;
      return Promise.resolve();
    },
    stopSharing: () => Promise.resolve(),
  };
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  requiredFixtureValue(
    entry.history,
    "the stack-size handles resize the stack once, on commit, for authors only requires entry.history",
  ).sync();
  driver.gotoCard(0);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "the stack-size handles resize the stack once, on commit, for authors only requires author.updates.at(-1)",
    ).resizable,
  ).toBe(true);
  pushes = 0;

  // Preview and cancel leave the stack alone; the readout follows the drag.
  author.resize({ width: 700, height: 400, phase: "preview" });
  author.resize({ width: 640, height: 400, phase: "cancel" });
  expect([entry.stack.width, entry.stack.height]).toEqual([640, 400]);
  expect(readouts).toEqual(["700 × 400", null]);
  expect(pushes).toBe(0);

  // A commit is the new size on the stack and on the surface, published once;
  // the object keeps its coordinates.
  author.resize({ width: 320, height: 200, phase: "preview" });
  author.resize({ width: 320, height: 200, phase: "commit" });
  expect([entry.stack.width, entry.stack.height]).toEqual([320, 200]);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "the stack-size handles resize the stack once, on commit, for authors only requires author.updates.at(-1)",
    ).size,
  ).toEqual({ width: 320, height: 200 });
  expect(entry.stack.cards[0].objects[0]).toMatchObject({ x: 1, y: 2, w: 80, h: 24 });
  expect(readouts.at(-1)).toBeNull();
  expect(pushes).toBe(1);

  // One history step: undo puts the old size back. (History is off while a
  // YoreLink session runs, as for every other edit.)
  sharing = false;
  requiredFixtureValue(
    entry.history,
    "the stack-size handles resize the stack once, on commit, for authors only requires entry.history",
  ).commit();
  expect(
    requiredFixtureValue(
      entry.history,
      "the stack-size handles resize the stack once, on commit, for authors only requires entry.history",
    ).undo(),
  ).toBe(true);
  expect([entry.stack.width, entry.stack.height]).toEqual([640, 400]);

  // A read-only peer has no handles, and a stray commit does nothing.
  driver.setAuthorEditable(false);
  expect(
    requiredFixtureValue(
      author.updates.at(-1),
      "the stack-size handles resize the stack once, on commit, for authors only requires author.updates.at(-1)",
    ).resizable,
  ).toBe(false);
  author.resize({ width: 500, height: 300, phase: "commit" });
  expect([entry.stack.width, entry.stack.height]).toEqual([640, 400]);
});

test("Undo and Redo come back on the surface once a share stops and the history is read again", async () => {
  const entry = entryFor(deck(), null as unknown as SlideDesignView);
  const author = recordingAuthor();
  let sharing = true;
  entry.view = { ...entry.view, author: author.author, setSizeReadout() {} } as SlideViewHandle;
  entry.shareMod = {
    isSharing: () => sharing,
    pushLocal: () => Promise.resolve(),
    stopSharing: () => Promise.resolve(),
  };
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  entry.stack = deck();
  requiredFixtureValue(
    entry.history,
    "Undo and Redo come back on the surface once a share stops and the history is read again requires entry.history",
  ).sync();
  driver.gotoCard(0);
  sharing = false;
  author.resize({ width: 320, height: 200, phase: "commit" });
  requiredFixtureValue(
    entry.history,
    "Undo and Redo come back on the surface once a share stops and the history is read again requires entry.history",
  ).commit();
  expect(author.editOperations()).toContain("undo");
  // A share starts: the history is off, and Slide's index reads it again
  // (showSharing → history.refresh()), so the surface stops offering Undo.
  sharing = true;
  requiredFixtureValue(
    entry.history,
    "Undo and Redo come back on the surface once a share stops and the history is read again requires entry.history",
  ).refresh();
  expect(author.editOperations()).not.toContain("undo");
  sharing = false;
  requiredFixtureValue(
    entry.history,
    "Undo and Redo come back on the surface once a share stops and the history is read again requires entry.history",
  ).refresh();
  expect(author.editOperations()).toContain("undo");
});

function rows(items: Menu[], label: string): Menu[] {
  const row = items.find((item) => item.getText() === label);
  if (!row) throw new Error(`missing submenu ${label}`);
  return row.items();
}

test("a read-only peer can jump cards but not change background or transition", () => {
  const stack = deck();
  stack.backgrounds.push({ id: "bg-two", objects: [] });
  stack.cards.push({ id: "card-two", bgId: "bg-two", transition: "wipe", objects: [] });
  const gotos: number[] = [];
  const assigned: string[] = [];
  const transitions: string[] = [];
  let editable = false;
  const commands = {
    goto: (index: number) => gotos.push(index),
    assignBackground: (bgId: string) => assigned.push(bgId),
    setTransition: (id: string) => transitions.push(id),
  };
  const locked = jumpMenuItems(stack, () => editable, commands);
  locked[1].click();
  expect(gotos).toEqual([1]);
  const backgrounds = rows(locked, "Background of Card 1");
  const entering = rows(locked, "Transition entering Card 1");
  expect(backgrounds.every((item) => !item.isEnabled())).toBe(true);
  expect(entering.every((item) => !item.isEnabled())).toBe(true);
  backgrounds[1].click();
  entering[1].click();
  expect(assigned).toEqual([]);
  expect(transitions).toEqual([]);

  // Opened while authoring, then the host drops before the click.
  editable = true;
  const open = jumpMenuItems(stack, () => editable, commands);
  const openBackgrounds = rows(open, "Background of Card 1");
  const openTransitions = rows(open, "Transition entering Card 1");
  expect(openBackgrounds[0].isEnabled()).toBe(true);
  editable = false;
  openBackgrounds[1].click();
  openTransitions.find((item) => item.getText() === "Dissolve")?.click();
  expect(assigned).toEqual([]);
  expect(transitions).toEqual([]);

  editable = true;
  openBackgrounds[1].click();
  openTransitions.find((item) => item.getText() === "Dissolve")?.click();
  expect(assigned).toEqual(["bg-two"]);
  expect(transitions).toEqual(["dissolve"]);
});

test("a shared deck without a persisted path publishes without scheduling a file save", async () => {
  const author = recordingAuthor();
  const entry = entryFor(deck(), author.author);
  entry.path = null;
  entry.id = "peer-deck";
  entry.isPeer = true;
  let pushes = 0;
  entry.shareMod = {
    isSharing: () => true,
    pushLocal: () => {
      pushes++;
      return Promise.resolve();
    },
    stopSharing: () => Promise.resolve(),
  };
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  driver.scheduleSave();
  expect(pushes).toBe(1);
  expect(entry.saveTimer).toBeNull();
  expect(driver.flushSave()).toBeUndefined();
});

test("jump-menu hints keep the legacy coercion of imported text content", () => {
  const stack = deck();
  Reflect.set(stack.cards[0].objects[0], "content", 42);
  const menu = jumpMenuItems(stack, () => true, {
    goto() {},
    assignBackground() {},
    setTransition() {},
  });
  expect(menu[0].getText()).toBe("Card 1 — 42");
});

test("another program's stack is shown on the card in view, unless the user is at it", async () => {
  const cards = (...ids: string[]) => ({
    ...deck(),
    cards: ids.map((id) => ({ ...deck().cards[0], id })),
  });
  const file = await fixtureVfs.write("/Home/deck.slide", {
    type: "slide",
    body: JSON.stringify(cards("one", "two")),
  });
  const entry = entryFor(deck(), recordingAuthor().author);
  Object.assign(entry.win, { own() {}, onKeyStroke() {}, isClosed: () => false });
  const id = requiredFixtureValue(file.id, "the stack's file");
  entry.id = id;
  const driver = createSlideDriver(chainHost(), entry);
  await driver.ready;
  driver.gotoCard(1);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = null;
  const shown = () => entry.stack?.cards[entry.stack.current]?.id;
  const steps: string[] = [];
  const replacing = () => {
    steps.push("shown");
    return true;
  };
  const elsewhere = (body: string) =>
    fixtureVfs.writeById(id, { type: "slide", body }).then(() => {});

  await elsewhere(JSON.stringify(cards("one", "other", "three")));
  await driver.revert({ ifUnedited: true, replacing: () => false });
  expect(shown()).toBe("two");
  await driver.revert({ ifUnedited: true, replacing });
  expect([shown(), entry.saveTimer]).toEqual(["other", null]);
  // What it shows already is no step, and what is no stack is not shown.
  await driver.revert({ ifUnedited: true, replacing });
  await elsewhere("{");
  expect(await driver.revert({ ifUnedited: true, replacing }).catch(() => "no stack")).toBe(
    "no stack",
  );
  expect([shown(), steps]).toEqual(["other", ["shown"]]);
});

test("a card's text counts as unsaved for as long as it is being typed", async () => {
  const { entry } = await editingDriver();
  // Its box is open, and a save that ends now does not have what is typed.
  expect(areChangesSaved(entry.win)).toBe(false);
  noteChangesSaved(entry.win, noteChange(entry.win));
  expect(areChangesSaved(entry.win)).toBe(false);
  entry.endText?.();
  expect(areChangesSaved(entry.win)).toBe(true);
});
