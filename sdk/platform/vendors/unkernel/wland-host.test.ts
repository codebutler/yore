import { test, expect, mock } from "bun:test";
import { createEngine } from "../../../../vendor/unkernel/wland/engine.mjs";
import { WlandDisplay, type LayerCommit } from "./wland-display.ts";
import { compose, gpuDamageRects, orderedLayers, type GpuImageRead } from "./wland-scene.ts";
import { attachWland } from "./wland-host.ts";
import { domKeyToCode, type PageToWl, type WlToPage } from "./wayland-protocol.ts";

async function setup(
  opts: {
    gl?: unknown;
    draw?: (image: unknown, width: number, height: number) => GpuImageRead | null;
  } = {},
) {
  const messages: WlToPage[] = [];
  let emit!: (e: unknown) => void;
  const engine = {
    start: mock(),
    dispose: mock(),
    setBounds: mock(),
    setOutput: mock(),
    tick: mock(),
    setVisible: mock(),
    setMinimized: mock(),
    pointerEnter: mock(),
    pointerLeave: mock(),
    pointerButton: mock(),
    pointerMotion: mock(),
    pointerAxis: mock(),
    keyboardEnter: mock(),
    keyboardLeave: mock(),
    key: mock(),
    selection: mock(() => ({ conn: 0, mimes: [] as string[] })),
    selectionBridged: mock(() => true as boolean | null),
    setSelection: mock(() => true),
    readSelection: mock((_mime: string, _opts?: { maxBytes?: number; timeout?: number }) =>
      Promise.resolve(null as Uint8Array | null),
    ),
  };
  const listener = { close: mock() };
  const vm = { vsock: { listen: () => listener }, shm: {}, gl: opts.gl };
  const port = {
    postMessage: (m: WlToPage) => {
      messages.push(m);
    },
    close: mock(),
    onmessage: (_: { data: PageToWl }) => {},
  };
  let options: {
    gpu?: { resolve(ref: unknown): unknown; release?(image: unknown): void };
    buffers?: { view?: (file: unknown, offset: number, length: number) => unknown };
  } = {};
  const make = (o: { onEvent: typeof emit } & typeof options) => {
    emit = o.onEvent;
    options = o;
    return Promise.resolve(engine);
  };
  const stop = await attachWland(
    vm as never,
    port as never,
    make as never,
    undefined,
    opts.draw ?? (() => null),
  );
  const post = (data: PageToWl) => {
    port.onmessage({ data });
  };
  const commit = (conn: number, surface: number, role = 1, inset = 0, maximized = false) => {
    emit({
      type: "commit",
      conn,
      surface,
      root: surface,
      maximized,
      parent: 0,
      role,
      x: 0,
      y: 0,
      z: 0,
      geometry: { x: inset, y: inset, width: 64 - 2 * inset, height: 64 - 2 * inset },
      width: 64,
      height: 64,
      logicalWidth: 64,
      logicalHeight: 64,
      format: "rgba",
      damage: Int32Array.of(0, 0, 1, 1),
      pixels: Uint8Array.of(1, 2, 3, 255),
    });
  };
  return { messages, engine, emit, post, stop, commit, options: () => options };
}
test("maximized CSD keeps control of its titlebar when GTK removes the shadow", async () => {
  const t = await setup();
  try {
    t.emit({ type: "maximize", conn: 2, surface: 9, maximized: true });
    t.commit(2, 9, 1, 10);
    t.commit(2, 9);
    const open = t.messages.findIndex((m) => m.w === "open");
    expect(t.messages[open]).toMatchObject({ clientDecorated: true });
    expect(t.messages.findIndex((m) => m.w === "maximize")).toBeGreaterThan(open);
    expect(t.messages.filter((m) => m.w === "decoration")).toEqual([]);
  } finally {
    t.stop();
  }
});
test("a silent client starting maximized uses the relay's default until its floating geometry arrives", async () => {
  const t = await setup();
  try {
    t.commit(2, 9, 1, 0, true);
    expect(t.messages[0]).toMatchObject({ w: "open", clientDecorated: true });
    t.commit(2, 9);
    expect(t.messages).toContainEqual({ w: "decoration", id: "2-9", clientDecorated: false });
  } finally {
    t.stop();
  }
});
test("restoring a client-minimized window resumes its wland frame callbacks", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    t.emit({ type: "minimize", conn: 2, surface: 9, minimized: true });
    t.post({ w: "focus", id: "2-9" });
    expect(t.engine.setMinimized).toHaveBeenCalledWith(2, 9, false);
  } finally {
    t.stop();
  }
});
test("pointer target and button transitions use connection and surface ids", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    const id = "2-9";
    for (const buttons of [1, 1, 3, 2, 0])
      t.post({ w: "pointer", kind: "move", id, x: 6, y: 4, buttons });
    expect(t.engine.pointerEnter).toHaveBeenCalledWith(2, 9, 6, 4);
    expect(t.engine.pointerButton.mock.calls.map((c) => (c as unknown[]).slice(2))).toEqual([
      [272, true],
      [273, true],
      [272, false],
      [273, false],
    ]);
    t.commit(3, 9);
    t.post({ w: "pointer", kind: "move", id: "3-9", x: 1, y: 2, buttons: 0 });
    expect(t.engine.pointerLeave).toHaveBeenCalledWith(2);
    expect(t.engine.pointerEnter).toHaveBeenCalledWith(3, 9, 1, 2);
    t.post({ w: "leave", id: "3-9" });
    expect(t.engine.pointerLeave).toHaveBeenCalledWith(3);
  } finally {
    t.stop();
  }
});
test("focus changes and deactivation leave the old guest", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    t.commit(3, 9);
    t.post({ w: "focus", id: "2-9" });
    t.post({ w: "focus", id: "3-9" });
    t.post({ w: "blur", id: "3-9" });
    expect(t.engine.keyboardLeave.mock.calls).toEqual([[2], [3]]);
  } finally {
    t.stop();
  }
});
test("frame dues tick visible surfaces and disconnect retires that connection only", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    t.commit(3, 2);
    expect(t.engine.tick).not.toHaveBeenCalled();
    t.post({ w: "due", ids: ["2-9"] });
    expect(t.engine.tick).toHaveBeenCalledTimes(1);
    t.post({ w: "visible", ids: ["3-2"] });
    expect(t.engine.setVisible).toHaveBeenCalledWith(2, 9, false);
    t.post({ w: "due", ids: ["2-9"] });
    expect(t.engine.tick).toHaveBeenCalledTimes(1);
    t.emit({ type: "disconnect", conn: 2 });
    expect(t.messages.filter((m) => m.w === "destroy")).toEqual([{ w: "destroy", id: "2-9" }]);
  } finally {
    t.stop();
  }
});
test("cursor retains incremental damage and hotspot", async () => {
  const t = await setup();
  try {
    t.commit(2, 9, 3);
    t.emit({ type: "cursor", conn: 2, surface: 9, hotspotX: 2, hotspotY: 4 });
    t.emit({
      type: "commit",
      conn: 2,
      surface: 9,
      role: 3,
      width: 64,
      height: 64,
      format: "rgba",
      damage: Int32Array.of(1, 0, 1, 1),
      pixels: Uint8Array.of(4, 5, 6, 255),
    });
    const m = t.messages.at(-1);
    expect(m).toMatchObject({ w: "cursor", hotspotX: 2, hotspotY: 4 });
    if (m?.w === "cursor" && "image" in m)
      expect(Array.from(m.image.data.subarray(0, 8))).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  } finally {
    t.stop();
  }
});

test("nested subsurfaces stack, crop and move in root coordinates", () => {
  const d = new WlandDisplay(() => {});
  const root = {
    conn: 1,
    surface: 20,
    parent: 0,
    root: 20,
    role: 1,
    x: 0,
    y: 0,
    z: 0,
    width: 4,
    height: 2,
    logicalWidth: 4,
    logicalHeight: 2,
  };
  const fill = (e: LayerCommit, r: number, g: number, b: number, a = 255) => {
    const data = new Uint8ClampedArray(e.width * e.height * 4);
    for (let n = 0; n < data.length; n += 4) data.set([r, g, b, a], n);
    d.commit(e, [{ x: 0, y: 0, w: e.width, h: e.height, data }]);
  };
  fill(root, 4, 5, 6);
  const child = {
    ...root,
    surface: 21,
    parent: 20,
    role: 2,
    z: 1,
    width: 2,
    height: 1,
    logicalWidth: 2,
    logicalHeight: 1,
    x: 1,
  };
  fill(child, 200, 0, 0);
  fill({ ...child, surface: 22, parent: 21, x: 2, width: 1, logicalWidth: 1 }, 0, 0, 200);
  const crop = { x: 1, y: 0, width: 2, height: 1 };
  d.viewport(20, crop);
  const pixel = () => [...compose(orderedLayers(d.layers, 20), crop).data];
  expect(pixel()).toEqual([200, 0, 0, 255, 0, 0, 200, 255]);
  expect(d.hit(20, 1, 0)).toEqual({ surface: 22, x: 0, y: 0 });
  d.position(22, 1, 0, 1);
  expect(pixel()).toEqual([0, 0, 200, 255, 200, 0, 0, 255]);
  d.remove(22);
  d.position(21, 1, 0, -1);
  expect(pixel()).toEqual([4, 5, 6, 255, 4, 5, 6, 255]);
});

test("translucent shm layers retain their color on an opaque root and on glass", () => {
  const d = new WlandDisplay(() => {});
  const e = {
    conn: 1,
    surface: 1,
    parent: 0,
    root: 1,
    role: 1,
    z: 0,
    x: 0,
    y: 0,
    width: 2,
    height: 1,
    logicalWidth: 2,
    logicalHeight: 1,
  };
  d.commit(e, [{ x: 0, y: 0, w: 2, h: 1, data: Uint8ClampedArray.of(0, 0, 255, 255, 0, 0, 0, 0) }]);
  d.commit({ ...e, surface: 2, parent: 1, role: 2, z: 1 }, [
    { x: 0, y: 0, w: 2, h: 1, data: Uint8ClampedArray.of(128, 0, 0, 128, 128, 0, 0, 128) },
  ]);
  expect([...compose(orderedLayers(d.layers, 1), e).data]).toEqual([
    128, 0, 127, 255, 255, 0, 0, 128,
  ]);
});
test("an unmapped surface closes its page window until it has content again", async () => {
  const t = await setup();
  try {
    t.emit({ type: "title", conn: 3, surface: 5, title: "Tip" });
    t.commit(3, 5);
    expect(t.messages.filter((m) => m.w === "open")).toHaveLength(1);
    // wland reports attach(NULL) + commit as role none; no commit carries it.
    t.emit({ type: "surface", conn: 3, surface: 5, role: 0, root: 5 });
    expect(t.messages.at(-1)).toEqual({ w: "destroy", id: "3-5" });
    // A role event for a surface that was never mapped sends nothing.
    t.emit({ type: "surface", conn: 3, surface: 6, role: 0, root: 6 });
    expect(t.messages.filter((m) => m.w === "destroy")).toHaveLength(1);
    t.commit(3, 5);
    const opens = t.messages.filter((m) => m.w === "open");
    expect(opens).toHaveLength(2);
    expect(opens[1]).toMatchObject({ id: "3-5", title: "Tip" });
  } finally {
    t.stop();
  }
});
test("an unmapped popup closes and its toplevel stays", async () => {
  const t = await setup();
  try {
    t.commit(4, 1);
    t.emit({
      type: "commit",
      conn: 4,
      surface: 2,
      root: 1,
      maximized: false,
      parent: 1,
      role: 4,
      x: 5,
      y: 5,
      z: 0,
      geometry: { x: 0, y: 0, width: 10, height: 10 },
      width: 10,
      height: 10,
      logicalWidth: 10,
      logicalHeight: 10,
      format: "rgba",
      damage: Int32Array.of(0, 0, 1, 1),
      pixels: Uint8Array.of(1, 2, 3, 255),
    });
    expect(t.messages.filter((m) => m.w === "open")).toHaveLength(2);
    t.emit({ type: "surface", conn: 4, surface: 2, role: 0, root: 1 });
    expect(t.messages.filter((m) => m.w === "destroy")).toEqual([{ w: "destroy", id: "4-2" }]);
  } finally {
    t.stop();
  }
});

class FakeImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}
function fakeCanvas() {
  return { width: 0, height: 0, getContext: () => ({ putImageData: mock() }) };
}
test("a commit that draws nothing on a paced view gets one page commit, then waits for its due", () => {
  const drawn = mock();
  const d = new WlandDisplay(drawn);
  d.viewport(5, { x: 0, y: 0, width: 4, height: 4 });
  const v = d.views.get(5);
  if (!v) throw Error("no view");
  v.target = {
    canvas: fakeCanvas() as never,
    context: fakeCanvas().getContext() as never,
    publish: null,
    paced: true,
  };
  v.dirty = null;
  d.frameRequested(5);
  expect(drawn).toHaveBeenCalledTimes(1);
  d.frameRequested(5);
  expect(drawn).toHaveBeenCalledTimes(1);
  v.ready = true;
  d.frameRequested(5);
  expect(drawn).toHaveBeenCalledTimes(2);
  v.ready = true;
  v.visible = false;
  d.frameRequested(5);
  expect(drawn).toHaveBeenCalledTimes(2);
});
test("a view the browser presents itself is ticked by the worker's clock only while visible", async () => {
  const g = globalThis as { ImageData?: unknown };
  const saved = g.ImageData;
  g.ImageData = FakeImageData;
  const t = await setup();
  try {
    t.commit(2, 9);
    t.post({ w: "bind", id: "2-9", canvas: fakeCanvas() as never, displayPaced: false });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const ticks = t.engine.tick.mock.calls.length;
    expect(ticks).toBeGreaterThan(1);
    t.post({ w: "visible", ids: [] });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const stopped = t.engine.tick.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(t.engine.tick.mock.calls.length).toBe(stopped);
    t.post({ w: "visible", ids: ["2-9"] });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(t.engine.tick.mock.calls.length).toBeGreaterThan(stopped);
  } finally {
    t.post({ w: "visible", ids: [] });
    t.stop();
    g.ImageData = saved;
  }
});
test("a due that arrives while a view is hidden is kept for when it is shown", async () => {
  const g = globalThis as { ImageData?: unknown };
  const saved = g.ImageData;
  g.ImageData = FakeImageData;
  const t = await setup();
  const drawn = () => t.messages.filter((m) => m.w === "drawn").length;
  try {
    t.commit(2, 9);
    t.post({ w: "bind", id: "2-9", canvas: fakeCanvas() as never, displayPaced: true });
    expect(drawn()).toBe(1);
    // Hidden while awaiting its due; the guest draws meanwhile.
    t.post({ w: "visible", ids: [] });
    t.commit(2, 9);
    expect(drawn()).toBe(1);
    // The owed due reaches the worker before the "visible" of the restore.
    t.post({ w: "due", ids: ["2-9"] });
    expect(t.engine.tick).not.toHaveBeenCalled();
    t.post({ w: "visible", ids: ["2-9"] });
    expect(drawn()).toBe(2);
  } finally {
    t.stop();
    g.ImageData = saved;
  }
});
test("pointer motion gets a tick on the worker's next frame, which sends it", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    t.post({ w: "pointer", id: "2-9", x: 3, y: 4, buttons: 0, kind: "move" });
    t.post({ w: "pointer", id: "2-9", x: 5, y: 6, buttons: 0, kind: "move" });
    expect(t.engine.pointerMotion).toHaveBeenCalledTimes(2);
    expect(t.engine.tick).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(t.engine.tick).toHaveBeenCalledTimes(1);
  } finally {
    t.stop();
  }
});

test("a guest GPU buffer is resolved through the renderer, flipped and opaque as its client said", async () => {
  const image = mock((_resource: number, _opts: unknown) => "bitmap");
  const t = await setup({ gl: { gpu: { image } } });
  try {
    const gpu = t.options().gpu;
    expect(gpu).toBeDefined();
    expect(gpu?.resolve({ resource: 7, format: 0x34325258, flags: 1 })).toBe("bitmap");
    expect(image).toHaveBeenLastCalledWith(7, { flipY: true, opaque: true });
    gpu?.resolve({ resource: 8, format: 0x34325241, flags: 0 });
    expect(image).toHaveBeenLastCalledWith(8, { flipY: false, opaque: false });
  } finally {
    t.stop();
  }
});
test("without a GPU renderer wland offers no GPU buffers", async () => {
  const t = await setup();
  try {
    expect(t.options().gpu).toBeUndefined();
  } finally {
    t.stop();
  }
});
test("a GPU buffer's commit maps its window from the drawn picture, and a missing picture waits", async () => {
  const reads: number[][] = [];
  const draw = mock(
    (_image: unknown, _w: number, _h: number): GpuImageRead =>
      (x, y, w, h) => {
        reads.push([x, y, w, h]);
        return new Uint8ClampedArray(w * h * 4).fill(255);
      },
  );
  const t = await setup({ draw });
  try {
    const gpuCommit = (image: unknown) => {
      t.emit({
        type: "commit",
        conn: 2,
        surface: 9,
        root: 9,
        maximized: false,
        parent: 0,
        role: 1,
        x: 0,
        y: 0,
        z: 0,
        geometry: { x: 0, y: 0, width: 64, height: 64 },
        width: 64,
        height: 64,
        logicalWidth: 64,
        logicalHeight: 64,
        format: "gpu",
        damage: Int32Array.of(0, 0, 64, 64),
        pixels: new Uint8Array(0),
        image,
      });
    };
    gpuCommit(null);
    expect(draw).not.toHaveBeenCalled();
    expect(t.messages.filter((m) => m.w === "open")).toEqual([]);
    gpuCommit("bitmap");
    expect(draw).toHaveBeenCalledWith("bitmap", 64, 64);
    expect(reads).toEqual([[0, 0, 64, 64]]);
    expect(t.messages.filter((m) => m.w === "open")).toHaveLength(1);
  } finally {
    t.stop();
  }
});
test("GPU damage rects carry premultiplied colour and malformed damage reads nothing", () => {
  const read = (_x: number, _y: number, w: number, h: number) =>
    Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 128 : 200));
  const [rect] = gpuDamageRects(4, 4, Int32Array.of(1, 1, 2, 1), read);
  expect(rect).toMatchObject({ x: 1, y: 1, w: 2, h: 1 });
  expect(Array.from(rect?.data ?? [])).toEqual([100, 100, 100, 128, 100, 100, 100, 128]);
  expect(gpuDamageRects(4, 4, Int32Array.of(3, 3, 2, 2), read)).toEqual([]);
});

function fakeGpuCanvas(width = 0, height = 0) {
  const ctx = {
    save: mock(),
    restore: mock(),
    beginPath: mock(),
    rect: mock(),
    clip: mock(),
    clearRect: mock(),
    drawImage: mock(),
    putImageData: mock(),
    getImageData: mock(),
  };
  return { width, height, ctx, getContext: () => ctx };
}

test("GPU layers composite via drawImage without getImageData or putImageData", () => {
  const created: ReturnType<typeof fakeGpuCanvas>[] = [];
  const drawn = mock();
  const d = new WlandDisplay(drawn, (w, h) => {
    const c = fakeGpuCanvas(w, h);
    created.push(c);
    return c as never;
  });
  const base: LayerCommit = {
    conn: 1,
    surface: 10,
    root: 10,
    parent: 0,
    role: 1,
    z: 0,
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    logicalWidth: 100,
    logicalHeight: 80,
  };
  const fakeBitmap = { tag: "virgl-frame" } as never;
  expect(d.commitGpu(base, fakeBitmap, Int32Array.of(0, 0, 100, 80))).toBe(true);
  expect(created).toHaveLength(1);
  const [layerCanvas] = created;
  if (!layerCanvas) throw new Error("expected layer canvas");
  expect(layerCanvas.ctx.drawImage).toHaveBeenCalledWith(fakeBitmap, 0, 0, 100, 80);
  expect(layerCanvas.ctx.getImageData).not.toHaveBeenCalled();

  d.viewport(10, { x: 0, y: 0, width: 100, height: 80 });
  const targetCanvas = fakeGpuCanvas(100, 80);
  d.bind({ w: "bind", id: "1-10", canvas: targetCanvas as never, displayPaced: true }, 10);
  expect(targetCanvas.ctx.drawImage).toHaveBeenCalledWith(
    layerCanvas,
    0,
    0,
    100,
    80,
    0,
    0,
    100,
    80,
  );
  expect(targetCanvas.ctx.putImageData).not.toHaveBeenCalled();
  expect(targetCanvas.ctx.getImageData).not.toHaveBeenCalled();
  expect(drawn).toHaveBeenCalledTimes(1);

  // Partial damage blits only the damaged rect on the layer canvas.
  expect(d.commitGpu(base, fakeBitmap, Int32Array.of(10, 20, 30, 15))).toBe(true);
  expect(layerCanvas.ctx.drawImage).toHaveBeenLastCalledWith(
    fakeBitmap,
    10,
    20,
    30,
    15,
    10,
    20,
    30,
    15,
  );
  d.remove(10);
  expect(layerCanvas.width).toBe(0);
  expect(layerCanvas.height).toBe(0);
});

test("in-place shm buffers expose zero-copy views to wland", async () => {
  const t = await setup();
  try {
    const buffers = t.options().buffers;
    expect(buffers?.view).toBeDefined();
    const pages = [new Uint8Array(4)];
    expect(buffers?.view?.({ inPlace: true, views: () => pages }, 0, 4)).toBe(pages);
    expect(buffers?.view?.({ inPlace: false, views: () => pages }, 0, 4)).toBeNull();
  } finally {
    t.stop();
  }
});

test("an acked configure emits a frame message even when the client keeps its size", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    const before = t.messages.filter((m) => m.w === "frame").length;
    t.commit(2, 9);
    expect(t.messages.filter((m) => m.w === "frame")).toHaveLength(before);
    t.emit({ type: "acked", conn: 2, surface: 9, serial: 1, width: 100, height: 80 });
    t.commit(2, 9);
    expect(t.messages.filter((m) => m.w === "frame")).toHaveLength(before + 1);
    expect(t.messages.at(-1)).toMatchObject({ w: "frame", id: "2-9", width: 64, height: 64 });
  } finally {
    t.stop();
  }
});

test("empty-code key events fall back to KeyboardEvent.key and synthesize Shift when needed", async () => {
  expect(domKeyToCode("a")).toEqual({ code: "KeyA" });
  expect(domKeyToCode("A")).toEqual({ code: "KeyA", shift: true });
  expect(domKeyToCode("!")).toEqual({ code: "Digit1", shift: true });
  expect(domKeyToCode("Enter")).toEqual({ code: "Enter" });
  expect(domKeyToCode("Unidentified")).toBeUndefined();

  const t = await setup();
  try {
    t.commit(2, 9);
    const id = "2-9";
    // Uppercase 'H' with empty code synthesizes ShiftLeft (42) around KeyH (35).
    t.post({ w: "key", id, code: "", key: "H", down: true });
    t.post({ w: "key", id, code: "", key: "H", down: false });
    // Lowercase 'i' with empty code sends KeyI (23) without Shift.
    t.post({ w: "key", id, code: "", key: "i", down: true });
    t.post({ w: "key", id, code: "", key: "i", down: false });
    // Physical ShiftLeft already held suppresses redundant synthetic Shift.
    t.post({ w: "key", id, code: "ShiftLeft", key: "Shift", down: true });
    t.post({ w: "key", id, code: "", key: "!", down: true });
    t.post({ w: "key", id, code: "", key: "!", down: false });
    t.post({ w: "key", id, code: "ShiftLeft", key: "Shift", down: false });
    expect(t.engine.key.mock.calls.map((c) => (c as unknown[]).slice(2))).toEqual([
      [42, true],
      [35, true],
      [35, false],
      [42, false],
      [23, true],
      [23, false],
      [42, true],
      [2, true],
      [2, false],
      [42, false],
    ]);
  } finally {
    t.stop();
  }
});

test("attention and focus events forward to the page and queue pre-open attention cleanly", async () => {
  const t = await setup();
  try {
    // Attention before first commit queues until open; focus before open is dropped.
    t.emit({ type: "attention", conn: 2, surface: 9, requested: true });
    t.emit({ type: "focus", conn: 2, surface: 9 });
    expect(t.messages).toEqual([]);

    t.commit(2, 9);
    const open = t.messages.findIndex((m) => m.w === "open");
    const attn = t.messages.findIndex((m) => m.w === "attention");
    expect(open).toBeGreaterThanOrEqual(0);
    expect(attn).toBeGreaterThan(open);
    expect(t.messages[attn]).toEqual({ w: "attention", id: "2-9", on: true });
    expect(t.messages.filter((m) => m.w === "focus-request")).toEqual([]);

    // Mapped surface forwards withdraw and focus-request immediately.
    t.emit({ type: "attention", conn: 2, surface: 9, requested: false });
    t.emit({ type: "focus", conn: 2, surface: 9 });
    expect(t.messages.slice(-2)).toEqual([
      { w: "attention", id: "2-9", on: false },
      { w: "focus-request", id: "2-9" },
    ]);

    // Unmapping clears any queued attention before a later remap.
    t.emit({ type: "surface", conn: 2, surface: 9, role: 0, root: 9 });
    t.emit({ type: "attention", conn: 2, surface: 9, requested: true });
    t.emit({ type: "surface", conn: 2, surface: 9, role: 0, root: 9 });
    t.commit(2, 9);
    expect(t.messages.filter((m) => m.w === "attention")).toHaveLength(2);
  } finally {
    t.stop();
  }
});

test("cursor updates request a worker tick without an idle 4 Hz polling timer", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(t.engine.tick).not.toHaveBeenCalled();
    t.emit({ type: "cursor", conn: 2, surface: 0, cursor: "pointer", hotspotX: 0, hotspotY: 0 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(t.engine.tick).toHaveBeenCalledTimes(1);
    t.commit(2, 10, 3);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(t.engine.tick).toHaveBeenCalledTimes(2);
  } finally {
    t.stop();
  }
});

test("wheel events pass non-zero value120 without spurious motion or button transitions", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    t.post({ w: "pointer", id: "2-9", x: 10, y: 12, buttons: 0, kind: "wheel", dy: 100, dx: -10 });
    expect(t.engine.pointerEnter).toHaveBeenCalledWith(2, 9, 10, 12);
    expect(t.engine.pointerMotion).not.toHaveBeenCalled();
    expect(t.engine.pointerButton).not.toHaveBeenCalled();
    expect(t.engine.pointerAxis.mock.calls.map((c) => (c as unknown[]).slice(2))).toEqual([
      [0, 100, 120],
      [1, -10, -12],
    ]);
  } finally {
    t.stop();
  }
});

test("reopening an unmapped toplevel marks open with remap:true", async () => {
  const t = await setup();
  try {
    t.commit(2, 9);
    expect(t.messages.find((m) => m.w === "open")).not.toHaveProperty("remap");
    t.emit({ type: "surface", conn: 2, surface: 9, role: 0, root: 9 });
    t.commit(2, 9);
    const opens = t.messages.filter((m) => m.w === "open");
    expect(opens).toHaveLength(2);
    expect(opens[1]).toMatchObject({ w: "open", id: "2-9", remap: true });
  } finally {
    t.stop();
  }
});

const WLAND_VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11, 0x22,
]);
const WLAND_VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

test("wland selection bridges guest PNG, HTML, and text to the page and negotiates fallback on invalid PNG", async () => {
  const t = await setup();
  try {
    // Guest offers valid PNG + HTML + UTF-8 text.
    t.engine.readSelection.mockImplementation((mime: string) => {
      if (mime === "image/png") return Promise.resolve(WLAND_VALID_PNG);
      if (mime === "text/html") return Promise.resolve(new TextEncoder().encode("<b>hi</b>"));
      if (mime === "text/plain;charset=utf-8")
        return Promise.resolve(new TextEncoder().encode("hi"));
      return Promise.resolve(null);
    });
    t.emit({
      type: "selection",
      conn: 2,
      mimes: ["image/jpeg", "image/png", "text/html", "text/plain;charset=utf-8"],
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(t.messages.at(-1)).toEqual({
      w: "selection",
      text: "hi",
      html: "<b>hi</b>",
      mimes: { "image/png": WLAND_VALID_PNG },
    });
    // JPEG was not wastefully read when PNG succeeded.
    expect(t.engine.readSelection.mock.calls.map((c) => c[0])).toEqual([
      "image/png",
      "text/html",
      "text/plain;charset=utf-8",
    ]);

    // When PNG payload is invalid, negotiation falls back to JPEG.
    t.messages.length = 0;
    t.engine.readSelection.mockClear();
    t.engine.readSelection.mockImplementation((mime: string) => {
      if (mime === "image/png") return Promise.resolve(new Uint8Array([0, 1, 2, 3]));
      if (mime === "image/jpeg") return Promise.resolve(WLAND_VALID_JPEG);
      return Promise.resolve(null);
    });
    t.emit({ type: "selection", conn: 2, mimes: ["image/png", "image/jpeg"] });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(t.messages).toEqual([{ w: "selection", mimes: { "image/jpeg": WLAND_VALID_JPEG } }]);

    // Unsupported-only offers or host-owned (conn=0) selection emit nothing.
    t.messages.length = 0;
    t.emit({ type: "selection", conn: 2, mimes: ["application/x-unknown"] });
    t.emit({ type: "selection", conn: 0, mimes: ["image/png"] });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(t.messages).toEqual([]);
  } finally {
    t.stop();
  }
});

test("wland selection drops superseded guest reads and expands host multi-MIME offers into engine.setSelection", async () => {
  const t = await setup();
  try {
    let resolveFirst!: (bytes: Uint8Array | null) => void;
    t.engine.readSelection.mockImplementation((mime: string) => {
      if (mime === "image/png") {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(new TextEncoder().encode("newer"));
    });
    t.emit({ type: "selection", conn: 2, mimes: ["image/png"] });
    t.emit({ type: "selection", conn: 3, mimes: ["UTF8_STRING"] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    resolveFirst(WLAND_VALID_PNG);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.messages).toEqual([{ w: "selection", text: "newer" }]);

    // Host → guest multi-MIME selection sets image, HTML, and text aliases.
    t.post({
      w: "selection",
      text: "copy",
      html: "<i>copy</i>",
      mimes: { "image/png": WLAND_VALID_PNG },
    });
    const lastSet = t.engine.setSelection.mock.calls.at(-1)?.[0] as Record<string, Uint8Array>;
    expect(lastSet["image/png"]).toEqual(WLAND_VALID_PNG);
    expect(new TextDecoder().decode(lastSet["text/html"])).toBe("<i>copy</i>");
    expect(new TextDecoder().decode(lastSet["text/html;charset=utf-8"])).toBe("<i>copy</i>");
    expect(new TextDecoder().decode(lastSet["text/plain;charset=utf-8"])).toBe("copy");
    expect(new TextDecoder().decode(lastSet["UTF8_STRING"])).toBe("copy");

    // Image-only host selection advertises only the image MIME (no empty text).
    t.post({ w: "selection", mimes: { "image/jpeg": WLAND_VALID_JPEG } });
    const imgOnly = t.engine.setSelection.mock.calls.at(-1)?.[0] as Record<string, Uint8Array>;
    expect(Object.keys(imgOnly)).toEqual(["image/jpeg"]);
    expect(imgOnly["image/jpeg"]).toEqual(WLAND_VALID_JPEG);

    // Invalid/empty host selection clears selection via setSelection(null).
    t.post({ w: "selection", mimes: { "image/png": new Uint8Array([1, 2]) } });
    expect(t.engine.setSelection.mock.calls.at(-1)?.[0]).toBeNull();
  } finally {
    t.stop();
  }
});

test("wland selection propagates dataControl metadata for focusless text and image offers", async () => {
  const t = await setup();
  try {
    t.engine.readSelection.mockImplementation((mime: string) => {
      if (mime === "text/plain;charset=utf-8")
        return Promise.resolve(new TextEncoder().encode("cli-copy"));
      if (mime === "image/png") return Promise.resolve(WLAND_VALID_PNG);
      return Promise.resolve(null);
    });

    // Data-control selection arrives with zero mapped surfaces and carries dataControl: true.
    t.emit({
      type: "selection",
      conn: 4,
      mimes: ["text/plain;charset=utf-8", "image/png"],
      dataControl: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(t.messages).toEqual([
      {
        w: "selection",
        text: "cli-copy",
        mimes: { "image/png": WLAND_VALID_PNG },
        dataControl: true,
      },
    ]);

    // Regular seat selection omits dataControl.
    t.messages.length = 0;
    t.emit({ type: "selection", conn: 2, mimes: ["text/plain;charset=utf-8"] });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(t.messages).toEqual([{ w: "selection", text: "cli-copy" }]);
    expect("dataControl" in (t.messages[0] ?? {})).toBe(false);
  } finally {
    t.stop();
  }
});

function wlStringBytes(value: string): Uint8Array {
  const raw = new TextEncoder().encode(value + "\0");
  const padded = (raw.length + 3) & ~3;
  const out = new Uint8Array(4 + padded);
  new DataView(out.buffer).setUint32(0, raw.length, true);
  out.set(raw, 4);
  return out;
}

function wlMsg(objectId: number, opcode: number, ...parts: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.length;
  const total = 8 + payloadLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, objectId, true);
  dv.setUint32(4, (total << 16) | opcode, true);
  let off = 8;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function wlU32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

function streamConnOpen(connId: number): Uint8Array {
  const out = new Uint8Array(5);
  out[0] = 0x03;
  new DataView(out.buffer).setUint32(1, connId, true);
  return out;
}

function streamWire(connId: number, ...msgs: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const m of msgs) len += m.length;
  const out = new Uint8Array(9 + len);
  out[0] = 0x01;
  const dv = new DataView(out.buffer);
  dv.setUint32(1, connId, true);
  dv.setUint32(5, len, true);
  let off = 9;
  for (const m of msgs) {
    out.set(m, off);
    off += m.length;
  }
  return out;
}

function parseRegistryGlobals(frames: readonly Uint8Array[], registryId: number) {
  const globals = new Map<string, { name: number; version: number }>();
  const dec = new TextDecoder();
  for (const frame of frames) {
    let off = 0;
    while (off < frame.length) {
      const type = frame[off++];
      if (type !== 0x01) break;
      const dv = new DataView(frame.buffer, frame.byteOffset + off);
      off += 4; // conn_id
      const wireLen = dv.getUint32(4, true);
      off += 4;
      const wireEnd = off + wireLen;
      while (off + 8 <= wireEnd) {
        const msgDv = new DataView(frame.buffer, frame.byteOffset + off);
        const obj = msgDv.getUint32(0, true);
        const word = msgDv.getUint32(4, true);
        const size = word >>> 16;
        const opcode = word & 0xffff;
        if (obj === registryId && opcode === 0 && size >= 16) {
          const name = msgDv.getUint32(8, true);
          const strLen = msgDv.getUint32(12, true);
          const iface = dec.decode(frame.subarray(off + 16, off + 16 + Math.max(0, strLen - 1)));
          const versionOff = off + 16 + ((strLen + 3) & ~3);
          const version = new DataView(frame.buffer, frame.byteOffset + versionOff).getUint32(
            0,
            true,
          );
          globals.set(iface, { name, version });
        }
        off += size;
      }
    }
  }
  return globals;
}

test("vendored wland.wasm advertises ext/zwlr data-control globals and emits dataControl selection without focus", async () => {
  const wasmBytes = await Bun.file(
    new URL("../../../../vendor/unkernel/wland/wland.wasm", import.meta.url),
  ).arrayBuffer();
  const outbound: Uint8Array[] = [];
  let linkHandlers!: {
    onOpen: () => void;
    onMessage: (data: ArrayBuffer) => void;
    onClose: () => void;
    onError: (err: unknown) => void;
  };
  const link = {
    start(h: typeof linkHandlers) {
      linkHandlers = h;
      h.onOpen();
    },
    send(data: Uint8Array) {
      outbound.push(new Uint8Array(data));
    },
    close() {},
  };
  const selectionEvents: { conn: number; mimes: string[]; dataControl?: boolean }[] = [];
  const engine = await createEngine({
    wasm: wasmBytes,
    link,
    onEvent(ev: { type: string; conn?: number; mimes?: string[]; dataControl?: boolean }) {
      if (ev.type === "selection") {
        selectionEvents.push({
          conn: ev.conn ?? 0,
          mimes: [...(ev.mimes ?? [])],
          ...(ev.dataControl ? { dataControl: true } : {}),
        });
      }
    },
  });
  try {
    engine.start();
    // Connect client 1 and request wl_registry (object 2) with zero surfaces mapped.
    linkHandlers.onMessage(streamConnOpen(1).buffer);
    linkHandlers.onMessage(streamWire(1, wlMsg(1, 1, wlU32(2))).buffer);

    const globals = parseRegistryGlobals(outbound, 2);
    const ext = globals.get("ext_data_control_manager_v1");
    const zwlr = globals.get("zwlr_data_control_manager_v1");
    const seat = globals.get("wl_seat");
    expect(ext).toBeDefined();
    expect(ext?.version).toBeGreaterThanOrEqual(1);
    expect(zwlr).toBeDefined();
    expect(zwlr?.version).toBeGreaterThanOrEqual(2);
    expect(seat).toBeDefined();
    if (!ext || !seat) throw new Error("expected ext_data_control_manager_v1 and wl_seat globals");

    // Bind wl_seat (id 3) and ext_data_control_manager_v1 (id 4), create data-control
    // source (id 5) + device (id 6), offer text + image/png, and set_selection with no focus.
    const bindGlobal = (name: number, iface: string, version: number, newId: number) =>
      wlMsg(2, 0, wlU32(name), wlStringBytes(iface), wlU32(version), wlU32(newId));

    linkHandlers.onMessage(
      streamWire(
        1,
        bindGlobal(seat.name, "wl_seat", 1, 3),
        bindGlobal(ext.name, "ext_data_control_manager_v1", 1, 4),
        // ext_data_control_manager_v1.create_data_source(id=5) -> opcode 0
        wlMsg(4, 0, wlU32(5)),
        // ext_data_control_manager_v1.get_data_device(id=6, seat=3) -> opcode 1
        wlMsg(4, 1, wlU32(6), wlU32(3)),
        // ext_data_control_source_v1.offer(mime) -> opcode 0
        wlMsg(5, 0, wlStringBytes("text/plain;charset=utf-8")),
        wlMsg(5, 0, wlStringBytes("image/png")),
        // ext_data_control_device_v1.set_selection(source=5) -> opcode 0
        wlMsg(6, 0, wlU32(5)),
      ).buffer,
    );

    expect(selectionEvents).toEqual([
      { conn: 1, mimes: ["text/plain;charset=utf-8", "image/png"], dataControl: true },
    ]);
    expect(engine.selection()).toEqual({
      conn: 1,
      mimes: ["text/plain;charset=utf-8", "image/png"],
      dataControl: true,
    });
  } finally {
    engine.dispose();
  }
});
