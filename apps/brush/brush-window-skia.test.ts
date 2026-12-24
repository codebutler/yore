import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import * as dialogs from "../../sdk/system/dialog.ts";
import * as documents from "../../sdk/system/documents.ts";
import { canvasDrawing } from "../../sdk/gui/canvas-surface.ts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Artboard, Canvas, Window } from "../../sdk/gui/toolkit.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { CORE_FONT_ASSETS, CORE_FONT_FACES } from "../../sdk/platform/font-assets.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { encodeBrushSurface, pickBrushColor, readBrushPixels } from "./strokes.ts";
import { createBrushDriver, type BrushEntry } from "./brush-window.ts";
import type { BrushViewHandle } from "./view.ts";
import type { BrushShareState } from "./share.ts";
import type { AppVfs } from "../../sdk/system/files.ts";

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("the production Brush driver draws every tool on the CPU CanvasKit host", async () => {
  const width = 640;
  const height = 480;
  const output = requiredFixtureValue(
    kit.MakeSurface(width, height),
    "the production Brush driver draws every tool on the CPU CanvasKit host requires kit.MakeSurface(width, height)",
  );
  const assetRoot = resolve(import.meta.dir, "../..");
  const faces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(
        async (asset): Promise<readonly [string, ArrayBuffer]> => [
          asset.id,
          new Uint8Array(await readFile(resolve(assetRoot, asset.path))).buffer,
        ],
      ),
    ),
  );
  const text = new SkiaText(kit, {
    faces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  });
  const renderer = new SkiaWidgetRenderer();
  const canvasHost = new Artboard().w(520).h(380);
  const win = new Window({ frame: { name: "Brush", width: 580, height: 440 } })
    .w(580)
    .h(440)
    .child(canvasHost);
  const mounted = win.mount(renderer, {
    kit,
    surface: output,
    text,
    palette: themePalette("light"),
    scale: 1,
    invalidate: () => {},
    environment: {
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const viewState = { fg: "", coords: "", status: "" };
  const view = {
    root: win,
    canvasHost,
    setActiveTool: () => {},
    setActiveSize: () => {},
    setFg: (value: string) => (viewState.fg = value),
    setBg: () => {},
    setStatus: (value: string) => (viewState.status = value),
    setCoords: (value: string) => (viewState.coords = value),
    setReadOnly: () => {},
    setShareStatus: () => {},
    clearShareStatus: () => {},
  } satisfies BrushViewHandle;
  const entry: BrushEntry = {
    win,
    view,
    driver: null,
    id: null,
    path: null,
    markEdited: () => {},
    baseSurface: null,
    tool: "pencil",
    size: 1,
    fg: "#000000",
    bg: "#ffffff",
    drawing: false,
    button: 0,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    draft: null,
    history: null,
    saveTimer: null,
    share: null,
    shareMod: null,
    isPeer: true,
    readOnly: false,
    shareInfo: null,
    unfollow: null,
  };
  let fileBlob: Blob | null = null;
  // A real disk's file: what it is comes with its record, its bytes do not.
  let diskBytes = new Blob([]);
  let writeHandler: (id: string, record: object) => Promise<object> = () =>
    fixturePromise(() => ({}));
  const vfs = {
    isWritablePath: () => true,
    readById: () => fixturePromise(() => ({ body: "", ...(fileBlob ? { blob: fileBlob } : {}) })),
    readBlob: () => fixturePromise(() => diskBytes),
    writeById: (id: string, record: object) => writeHandler(id, record),
  } as AppVfs;
  let scheduledSave: (() => void) | null = null;
  let captureFailure: { active: boolean; error: unknown } = { active: false, error: undefined };
  const driver = createBrushDriver(
    canvasHost,
    entry,
    vfs,
    {
      setTimeout(callback) {
        scheduledSave = callback;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout() {
        scheduledSave = null;
      },
    },
    (surface) => {
      if (captureFailure.active) throw captureFailure.error;
      return encodeBrushSurface(surface);
    },
  );
  entry.driver = driver;
  await driver.ready;
  win.reveal(false);
  win.flush();
  const tree = renderer.tree(win.frameId());
  const skiaCanvases = canvasHost.childNodes[0].childNodes[0].childNodes.filter(
    (child): child is Canvas =>
      child instanceof Canvas && child.state.content.canvasSurface?.profile === "drawing",
  );
  const [base, preview] = skiaCanvases;
  const rect = tree.visualRect(base.id);
  const point = (x: number, y: number) => ({ x: rect.left + x, y: rect.top + y });
  const pointer = (
    type: "down" | "move" | "up",
    at: readonly [number, number],
    id: number,
    button: number,
    buttons: number,
  ) =>
    renderer.pointer(tree, {
      type,
      ...point(...at),
      pointerId: id,
      button,
      buttons,
    });
  let pointerId = 1;
  const stroke = (tool: string, from: readonly [number, number], to = from) => {
    driver.setTool(tool);
    const id = pointerId++;
    pointer("down", from, id, 0, 1);
    if (to !== from) pointer("move", to, id, 0, 1);
    pointer("up", to, id, 0, 0);
  };

  driver.setFg("#cc2244");
  stroke("pencil", [10, 10]);
  driver.setSize(5);
  stroke("brush", [20, 20], [40, 20]);
  stroke("eraser", [10, 10]);
  stroke("line", [50, 30], [90, 30]);
  stroke("rect", [100, 40], [140, 80]);
  stroke("ellipse", [150, 40], [190, 80]);
  driver.setFg("#336699");
  stroke("fill", [300, 200]);
  driver.setFg("#ff00ff");
  stroke("picker", [300, 200]);

  expect(viewState.fg).toBe("#336699");
  const pixels = readBrushPixels(
    requiredFixtureValue(
      entry.baseSurface,
      "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
    ),
  );
  expect(pixels.data.some((value) => value !== 255)).toBe(true);
  const encoded = await driver.snapshot();
  expect(encoded.startsWith("data:image/png;base64,")).toBe(true);

  entry.isPeer = false;
  entry.path = "/Home/Documents/Brush.png";
  entry.id = "brush-save-fixture";
  // Accept all revisions created while exercising the tools above so the
  // following saves describe only the pointer operation under test.
  await driver.flushSave();

  // Firing the injected debounce clock represents a stroke held longer than
  // SAVE_DEBOUNCE_MS. A later mutation must create a newer serialized body,
  // and shutdown/loss must synchronously capture that latest revision.
  const longStrokeWrites: Uint8Array[] = [];
  const midStrokeWrite = deferred<undefined>();
  writeHandler = async (_id, record) => {
    const blob = (record as { blob: Blob }).blob;
    longStrokeWrites.push(new Uint8Array(await blob.arrayBuffer()));
    if (longStrokeWrites.length === 1) midStrokeWrite.resolve(undefined);
    return {};
  };
  driver.setTool("brush");
  driver.setSize(5);
  driver.setFg("#f43f5e");
  pointer("down", [220, 100], 60, 0, 1);
  pointer("move", [240, 100], 60, 0, 1);
  const elapsedDebounce = scheduledSave;
  expect(elapsedDebounce).not.toBeNull();
  scheduledSave = null;
  requiredFixtureValue(
    elapsedDebounce,
    "the production Brush driver draws every tool on the CPU CanvasKit host requires elapsedDebounce",
  )();
  await midStrokeWrite.promise;
  pointer("move", [280, 100], 60, 0, 1);
  const afterLateMove = await driver.snapshot();
  const afterLateMoveBytes = Uint8Array.from(Buffer.from(afterLateMove.split(",")[1], "base64"));
  await driver.flushSave();
  expect(longStrokeWrites).toHaveLength(2);
  expect(longStrokeWrites[0]).not.toEqual(afterLateMoveBytes);
  expect(longStrokeWrites[1]).toEqual(afterLateMoveBytes);
  renderer.cancelHostInput(tree, { type: "pointer", pointerId: 60 });
  expect(entry.drawing).toBe(false);
  await driver.flushSave();
  expect(longStrokeWrites.at(-1)).toEqual(afterLateMoveBytes);

  // Mouse chords keep the first accepted pointer/button as the owner. The
  // secondary down and release cannot move the origin or switch to bg color.
  driver.setTool("line");
  driver.setSize(1);
  driver.setFg("#12ab34");
  driver.setBg("#f0e1d2");
  pointer("down", [310, 50], 61, 0, 1);
  const chordOrigin = { x: entry.startX, y: entry.startY };
  pointer("down", [400, 100], 61, 2, 3);
  expect({ x: entry.startX, y: entry.startY, button: entry.button }).toEqual({
    ...chordOrigin,
    button: 0,
  });
  pointer("up", [400, 100], 61, 2, 1);
  expect(entry.drawing).toBe(true);
  pointer("move", [350, 50], 61, 0, 1);
  pointer("up", [350, 50], 61, 0, 0);
  expect(entry.drawing).toBe(false);
  expect(
    pickBrushColor(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
      chordOrigin.x,
      chordOrigin.y,
    ),
  ).toBe("#12ab34");
  driver.setBg("#ffffff");
  await driver.flushSave();

  // Losing capture discards every geometric preview without touching artwork.
  for (const tool of ["line", "rect", "ellipse"] as const) {
    const beforeCancel = readBrushPixels(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
    ).data.slice();
    driver.setTool(tool);
    const id = pointerId++;
    pointer("down", [40, 180], id, 0, 1);
    pointer("move", [100, 230], id, 0, 1);
    expect(readBrushPixels(canvasDrawing(preview)).data.some((value) => value !== 0)).toBe(true);
    renderer.cancelHostInput(tree, { type: "pointer", pointerId: id });
    expect(entry.drawing).toBe(false);
    expect(
      readBrushPixels(
        requiredFixtureValue(
          entry.baseSurface,
          "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
        ),
      ).data,
    ).toEqual(beforeCancel);
    expect(readBrushPixels(canvasDrawing(preview)).data.every((value) => value === 0)).toBe(true);
  }

  const outline = canvasHost.childNodes[1];
  const cornerHandle = requiredFixtureValue(
    canvasHost.childNodes.at(-1),
    "the production Brush driver draws every tool on the CPU CanvasKit host requires canvasHost.childNodes.at(-1)",
  );
  const exposeCornerHandle = (id: number) => {
    win.flush();
    const handle = tree.visualRect(cornerHandle.id);
    const center = { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 };
    renderer.pointer(tree, {
      type: "move",
      ...center,
      pointerId: id,
      button: 0,
      buttons: 0,
    });
    win.flush();
    return center;
  };

  // Resize loss removes only the outline. It never commits the candidate size.
  const resizeStart = exposeCornerHandle(70);
  renderer.pointer(tree, {
    type: "down",
    ...resizeStart,
    pointerId: 70,
    button: 0,
    buttons: 1,
  });
  renderer.pointer(tree, {
    type: "move",
    x: resizeStart.x + 40,
    y: resizeStart.y + 30,
    pointerId: 70,
    button: 0,
    buttons: 1,
  });
  expect(outline.state.layout.hidden).toBe(false);
  renderer.cancelHostInput(tree, { type: "pointer", pointerId: 70 });
  expect(outline.state.layout.hidden).toBe(true);
  expect(driver.canvasSize()).toEqual({ width: 480, height: 320 });

  // A known host allocation rejection is a recoverable Brush operation. The
  // driver reports it and keeps the rolled-back artwork live; unknown errors
  // remain fatal and are covered by the direct prepCanvas case below.
  const beforeRejectedHandleResize = readBrushPixels(
    requiredFixtureValue(
      entry.baseSurface,
      "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
    ),
  ).data.slice();
  const previewBackingForHandle = preview.backing.bind(preview);
  preview.backing = (() => {
    throw new Error("CanvasKit surface allocation failed");
  }) as typeof preview.backing;
  const rejectedResizeStart = exposeCornerHandle(71);
  renderer.pointer(tree, {
    type: "down",
    ...rejectedResizeStart,
    pointerId: 71,
    button: 0,
    buttons: 1,
  });
  renderer.pointer(tree, {
    type: "move",
    x: rejectedResizeStart.x + 20,
    y: rejectedResizeStart.y + 20,
    pointerId: 71,
    button: 0,
    buttons: 1,
  });
  expect(() =>
    renderer.pointer(tree, {
      type: "up",
      x: rejectedResizeStart.x + 20,
      y: rejectedResizeStart.y + 20,
      pointerId: 71,
      button: 0,
      buttons: 0,
    }),
  ).not.toThrow();
  preview.backing = previewBackingForHandle;
  expect(viewState.status).toBe("Resize unavailable — canvas unchanged");
  expect(driver.canvasSize()).toEqual({ width: 480, height: 320 });
  expect(
    readBrushPixels(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
    ).data,
  ).toEqual(beforeRejectedHandleResize);

  const told = spyOn(documents, "documentSaveFailed").mockImplementation(() => {});
  const firstWrite = deferred<object>();
  const secondWrite = deferred<object>();
  const firstWriteEntered = deferred<undefined>();
  const secondWriteEntered = deferred<undefined>();
  const writes: Array<{ id: string; record: object }> = [];
  writeHandler = (id, record) => {
    writes.push({ id, record });
    (writes.length === 1 ? firstWriteEntered : secondWriteEntered).resolve(undefined);
    return writes.length === 1 ? firstWrite.promise : secondWrite.promise;
  };
  driver.scheduleSave();
  const firstSave = driver.flushSave();
  await firstWriteEntered.promise;
  expect(writes).toHaveLength(1);
  driver.scheduleSave();
  const secondSave = driver.flushSave();
  expect(writes).toHaveLength(1);
  const firstFailure = new Error("first serialized save failed");
  firstWrite.reject(firstFailure);
  expect(firstSave).rejects.toBe(firstFailure);
  await Promise.resolve();
  await secondWriteEntered.promise;
  expect(writes).toHaveLength(2);
  secondWrite.resolve({});
  await secondSave;

  const timerFailure = new Error("debounced save failed");
  const timerWriteEntered = deferred<undefined>();
  writeHandler = () => {
    return fixturePromise(() => {
      timerWriteEntered.resolve(undefined);
      throw timerFailure;
    });
  };
  driver.scheduleSave();
  const fireScheduledSave = scheduledSave;
  expect(fireScheduledSave).not.toBeNull();
  requiredFixtureValue(
    fireScheduledSave,
    "the production Brush driver draws every tool on the CPU CanvasKit host requires fireScheduledSave",
  )();
  await timerWriteEntered.promise;
  expect(driver.flushSave()).rejects.toBe(timerFailure);
  expect(told.mock.calls.map(([, error]) => error)).toEqual([firstFailure, timerFailure]);
  await Promise.resolve();
  writeHandler = () => fixturePromise(() => ({}));
  driver.scheduleSave();
  await driver.flushSave();

  const blockedWrite = deferred<object>();
  const blockedWriteEntered = deferred<undefined>();
  const olderWriteFailure = new Error("older accepted write failed");
  writeHandler = () => {
    blockedWriteEntered.resolve(undefined);
    return blockedWrite.promise;
  };
  driver.scheduleSave();
  const olderFlush = driver.flushSave();
  await blockedWriteEntered.promise;
  captureFailure = { active: true, error: undefined };
  driver.scheduleSave();
  const newerFlush = driver.flushSave();
  // Brush onQuit awaits this same operation. A concurrent lifecycle waiter
  // must retain the blocked accepted write just as the initiating flush does.
  const quitFlush = driver.flushSave();
  let newerSettled = false;
  let quitSettled = false;
  void newerFlush.then(
    () => {
      newerSettled = true;
    },
    () => {
      newerSettled = true;
    },
  );
  void quitFlush.then(
    () => {
      quitSettled = true;
    },
    () => {
      quitSettled = true;
    },
  );
  await Promise.resolve();
  expect(newerSettled).toBe(false);
  expect(quitSettled).toBe(false);
  blockedWrite.reject(olderWriteFailure);
  expect(olderFlush).rejects.toBe(olderWriteFailure);
  await Promise.resolve();
  let newerFailure: unknown = Symbol("no failure");
  try {
    await newerFlush;
  } catch (error) {
    newerFailure = error;
  }
  expect(newerFailure).toBeUndefined();
  // The user is told of the picture that could not be encoded too, last.
  expect(told.mock.calls.slice(2).map(([, error]) => error)).toEqual([
    olderWriteFailure,
    undefined,
  ]);
  let quitFailure: unknown = Symbol("no failure");
  try {
    await quitFlush;
  } catch (error) {
    quitFailure = error;
  }
  expect(quitFailure).toBeUndefined();
  expect(newerSettled).toBe(true);
  expect(quitSettled).toBe(true);
  captureFailure = { active: false, error: undefined };
  writeHandler = () => fixturePromise(() => ({}));
  driver.scheduleSave();
  await driver.flushSave();

  // While the board is shared, the host's file gets what the host draws and
  // what the others draw; a guest's window writes and marks nothing.
  let sharedWrites = 0;
  writeHandler = () => fixturePromise(() => ({ write: ++sharedWrites }));
  const edits = spyOn(entry, "markEdited");
  entry.share = {} as BrushShareState;
  entry.isPeer = false;
  driver.scheduleSave();
  await driver.flushSave();
  expect([sharedWrites, edits.mock.calls.length]).toEqual([1, 1]);
  driver.remoteDrawn();
  await driver.flushSave();
  expect([sharedWrites, edits.mock.calls.length]).toEqual([2, 1]);
  entry.isPeer = true;
  driver.scheduleSave();
  driver.remoteDrawn();
  await driver.flushSave();
  expect([sharedWrites, edits.mock.calls.length]).toEqual([2, 1]);
  entry.share = null;
  edits.mockRestore();
  writeHandler = () => fixturePromise(() => ({}));

  const beforeFailedResize = readBrushPixels(
    requiredFixtureValue(
      entry.baseSurface,
      "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
    ),
  );
  const baseBeforeFailedResize = requiredFixtureValue(
    entry.baseSurface,
    "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
  );
  const previewBacking = preview.backing.bind(preview);
  preview.backing = (() => {
    throw new Error("preview allocation failed");
  }) as typeof preview.backing;
  expect(driver.prepCanvas()).rejects.toThrow("preview allocation failed");
  await Promise.resolve();
  preview.backing = previewBacking;
  expect(readBrushPixels(baseBeforeFailedResize).data).toEqual(beforeFailedResize.data);
  expect(driver.canvasSize()).toEqual({ width: 480, height: 320 });
  expect(readBrushPixels(entry.baseSurface).data).toEqual(beforeFailedResize.data);

  driver.clearAll();
  expect(
    readBrushPixels(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
    ).data.every((value) => value === 255),
  ).toBe(true);
  // Undo is the document window's history fallback now; run the same history.
  expect(
    requiredFixtureValue(
      entry.history,
      "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.history",
    ).undo(),
  ).toBe(true);
  expect(
    readBrushPixels(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
    ).data.some((value) => value !== 255),
  ).toBe(true);

  // A file that is no picture Brush can read: it says so, and what is drawn
  // cannot be saved over it.
  // The window of this test is never on a desktop, so it shows when asked.
  const showing = spyOn(win, "isSuspended").mockReturnValue(false);
  const refusal = spyOn(dialogs, "alertDialog").mockResolvedValue(undefined);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  fileBlob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"]);
  entry.id = "drawing";
  entry.path = "/Home/drawing.svg";
  await driver.loadInto();
  expect(entry.readOnly).toBe(true);
  expect(refusal.mock.calls[0]?.[0]).toContain("drawing.svg” is not a picture Brush can open");
  // The file is a picture again (a version put back).
  fileBlob = null;
  await driver.loadInto();
  expect(entry.readOnly).toBe(false);
  // A picture on a real disk is shown, not taken for a new one: the next
  // stroke would have saved an empty picture over it.
  const drawn = requiredFixtureValue(kit.MakeSurface(9, 7), "a small CanvasKit surface");
  const shot = drawn.makeImageSnapshot();
  const png = requiredFixtureValue(shot.encodeToBytes(), "PNG bytes of the small surface");
  shot.delete();
  drawn.dispose();
  diskBytes = new Blob([png.slice()]);
  await driver.loadInto();
  expect(driver.canvasSize()).toEqual({ width: 9, height: 7 });
  diskBytes = new Blob(["not a picture"]);
  await driver.loadInto();
  expect(entry.readOnly).toBe(true);
  expect(refusal).toHaveBeenCalledTimes(2);
  showing.mockRestore();
  refusal.mockRestore();
  logged.mockRestore();

  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  mounted.dispose();
  expect(() =>
    readBrushPixels(
      requiredFixtureValue(
        entry.baseSurface,
        "the production Brush driver draws every tool on the CPU CanvasKit host requires entry.baseSurface",
      ),
    ),
  ).toThrow("not mounted");
  text.dispose();
  output.dispose();
});
