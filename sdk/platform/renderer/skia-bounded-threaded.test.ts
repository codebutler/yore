import { required as requireFixture } from "../../std/testing/required.ts";
// Pixel parity for the sparse damage path used by layout-worker windows.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { Style } from "../../gui/internal/style.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { bindTestStorage } from "../storage-test-fixture.ts";
import { themePalette } from "../theme-palette.ts";
import type { WindowFramePaperAppearance } from "./types.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { ThreadedSceneLayout } from "./threaded-scene-layout.ts";
import { endLayoutThreads } from "./skia-layout-thread.ts";
import { hitDebugEnabled, resetHitDebugForTests } from "./skia-hit-debug.ts";
import { transformPoint } from "./paint-transform.ts";
import type { WidgetId } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const palette = themePalette("light");
const pixels = {
  width: 320,
  height: 240,
  colorType: kit.ColorType.RGBA_8888,
  alphaType: kit.AlphaType.Premul,
  colorSpace: kit.ColorSpace.SRGB,
};

let release: Array<() => void | Promise<void>> = [];
const storageValues = new Map([["yore.skia.layoutThread", "always"]]);
beforeAll(() => {
  endLayoutThreads();
  release = [
    bindTestStorage(storageValues),
    bindModuleWorkerFactory((url) => new Worker(url, { type: "module" })),
  ];
});
afterAll(async () => {
  endLayoutThreads();
  for (const undo of release) await Promise.resolve(undo());
});

function fixture(root: Window) {
  const surface = requireFixture(
    kit.MakeSurface(320, 240),
    "skia-bounded-threaded.test.ts:53: expected kit.MakeSurface(320, 240)",
  );
  const scratch = requireFixture(
    kit.MakeSurface(320, 240),
    "skia-bounded-threaded.test.ts:54: expected kit.MakeSurface(320, 240)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette,
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 320,
        viewportHeight: 240,
        containingWidth: 320,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  root.reveal(false);
  expect(tree.layout).toBeInstanceOf(ThreadedSceneLayout);
  const draw = async () => {
    mounted.flush();
    tree.flush();
    const layout = tree.layout as ThreadedSceneLayout;
    for (let i = 0; i < 200 && !layout.current; i++) await Bun.sleep(5);
    expect(layout.current).toBe(true);
    renderer.draw(tree);
    await Bun.sleep(0); // The full-record extent index is built off the frame.
    expect(tree.cachedPicture).not.toBeNull();
  };
  const compare = (tolerance = 2) => {
    const cached = requireFixture(
      surface.getCanvas().readPixels(0, 0, pixels),
      "skia-bounded-threaded.test.ts:91: expected surface.getCanvas().readPixels(0, 0, pixels)",
    );
    const canvas = scratch.getCanvas();
    canvas.clear(kit.Color(...palette.background.rgb, palette.background.opacity));
    canvas.save();
    canvas.translate(tree.left, tree.top);
    tree.painter.paint(
      canvas,
      tree.scene,
      tree.layout,
      tree.pendingSliderProjections,
      tree.progressStarts,
    );
    canvas.restore();
    const direct = requireFixture(
      canvas.readPixels(0, 0, pixels),
      "skia-bounded-threaded.test.ts:104: expected canvas.readPixels(0, 0, pixels)",
    );
    let maximum = 0;
    for (let i = 0; i < cached.length; i++)
      maximum = Math.max(maximum, Math.abs(cached[i] - direct[i]));
    expect(maximum).toBeLessThanOrEqual(tolerance);
  };
  return {
    root,
    tree,
    renderer,
    draw,
    compare,
    dispose: () => {
      mounted.dispose();
      text.dispose();
      scratch.dispose();
      surface.dispose();
    },
  };
}

function activate(host: ReturnType<typeof fixture>, active: boolean): void {
  const tree = host.tree;
  const projection = host.renderer.prepareWindowFrameProjection(tree, {
    id: tree.scene.rootId,
    revision: tree.frameProjectionIssuedRevision + 1,
    expectedAcceptedRevision: tree.frameProjectionAcceptedRevision,
    state: {
      visible: true,
      minimized: false,
      active,
      closed: false,
      collapsed: false,
      maximized: false,
      attention: false,
      notResponding: false,
      offDesktop: false,
      taskButtonHidden: false,
      pinned: false,
      unsaved: false,
    },
  });
  projection.commit();
  projection.publish();
}

const paper: WindowFramePaperAppearance = {
  colorId: "paper",
  palette: {
    accent: { rgb: [180, 20, 30], opacity: 1 },
    paper: { rgb: [250, 240, 200], opacity: 1 },
    ink: { rgb: [40, 30, 20], opacity: 1 },
    lineColor: { rgb: [180, 20, 30], opacity: 0.25 },
    thumb: { rgb: [180, 20, 30], opacity: 1 },
  },
};

test("threaded paper scrollbar activation re-records the cached picture and matches a full paint", async () => {
  const scroller = new Box().w(150).h(70).scrollY().flexCol();
  for (let i = 0; i < 12; i++)
    scroller.child(
      new Box()
        .w(130)
        .h(20)
        .flexNone()
        .background(Color.rgb(220 - i * 5, 190, 130)),
    );
  const root = new Window({ frame: { name: "Paper", width: 220, height: 175 } }).child(scroller);
  root.setPaperAppearance(paper);
  const host = fixture(root);
  try {
    await host.draw();
    host.compare();
    activate(host, true);
    await host.draw();
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(5);
      await host.draw();
    }
    const records: boolean[] = [];
    const original = host.tree.painter.paint.bind(host.tree.painter);
    host.tree.painter.paint = (...args) => {
      records.push(args[6] === true);
      {
        original(...args);
        return;
      }
    };
    for (const active of [false, true]) {
      records.length = 0;
      activate(host, active);
      await host.draw();
      expect(records).toContain(true); // cached full record, not a direct paint
      host.compare();
      await host.draw(); // reset the cache miss counter before the next activation
    }
  } finally {
    host.dispose();
  }
}, 60_000);

test("threaded focused editor activation repaints its extent in an ordinary window", async () => {
  const editor = new CodeEditor().doc("caret\nselection").w(150).h(80);
  const root = new Window({
    frame: { name: "Editor", width: 220, height: 150, noTitlebar: true },
  }).child(editor);
  const host = fixture(root);
  try {
    await host.draw();
    editor.focus();
    await host.draw();
    activate(host, true);
    await host.draw();
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(5);
      await host.draw();
    }
    const culls: boolean[] = [];
    const original = host.tree.painter.paint.bind(host.tree.painter);
    host.tree.painter.paint = (...args) => {
      culls.push(args[5] !== undefined);
      {
        original(...args);
        return;
      }
    };
    for (const active of [false, true]) {
      culls.length = 0;
      activate(host, active);
      await host.draw();
      host.compare(3);
      expect(culls).toContain(true);
    }
  } finally {
    host.dispose();
  }
}, 60_000);

test("threaded empty damage reuses the picture while compositing opacity", async () => {
  const root = new Window({
    frame: { name: "Plain", width: 210, height: 140, noTitlebar: true },
  }).child(
    new Box()
      .w(80)
      .h(60)
      .background(Color.rgb(190, 40, 70)),
  );
  const host = fixture(root);
  try {
    await host.draw();
    let paints = 0;
    const original = host.tree.painter.paint.bind(host.tree.painter);
    host.tree.painter.paint = (...args) => {
      paints++;
      {
        original(...args);
        return;
      }
    };
    activate(host, false);
    await host.draw();
    expect(paints).toBe(0);
    host.compare();
  } finally {
    host.dispose();
  }
}, 60_000);

test("a stationary pointer skips distant changes and finds content moved underneath", async () => {
  storageValues.set("yore.skia.hitDebug", "1");
  resetHitDebugForTests();
  const near = new Box()
    .absolute()
    .left(10)
    .top(10)
    .w(40)
    .h(40)
    .background(Color.rgb(210, 30, 50));
  const far = new Box()
    .absolute()
    .left(130)
    .top(10)
    .w(40)
    .h(40)
    .translate(15, 0)
    .background(Color.rgb(30, 70, 220));
  const root = new Window({
    frame: { name: "Pointer", width: 220, height: 160 },
  }).child(new Box().relative().w(190).h(80).children([near, far]));
  const host = fixture(root);
  try {
    await host.draw();
    const box = host.tree.layout.get(near.id).rect;
    const x = box.left + 20,
      y = box.top + 20;
    host.renderer.pointer(host.tree, { type: "move", x, y, pointerId: 91 });
    await host.draw();
    expect(host.tree.presentationPath[0]).toBe(near.id);
    expect(hitDebugEnabled()).toBe(true);
    const hits = (
      globalThis as {
        yoreSkiaHits: {
          reset(): void;
          dump(): { walked: number; spatialReused: number };
        };
      }
    ).yoreSkiaHits;
    hits.reset();
    const scene = host.tree.scene.revision;
    const revision = host.tree.hitRevision;
    far.background(Color.rgb(40, 130, 200)).flush();
    host.tree.flush();
    expect(host.tree.hitUnchangedOutsideChanges(scene, revision, x, y)).toBe(true);
    await host.draw();
    const distantPaintHits = hits.dump();
    expect(distantPaintHits.walked).toBe(0);
    expect(distantPaintHits.spatialReused).toBeGreaterThan(0);
    expect(host.tree.presentationPath[0]).toBe(near.id);

    // The first draw may leave the old picture stale while threaded layout
    // catches up. Draw the current scene, then wait for its deferred extent
    // snapshot before using that picture as a spatial-reuse baseline.
    for (
      let i = 0;
      i < 200 &&
      !host.tree.hitUnchangedOutsideChanges(host.tree.scene.revision, host.tree.hitRevision, x, y);
      i++
    )
      await host.draw();
    expect(
      host.tree.hitUnchangedOutsideChanges(host.tree.scene.revision, host.tree.hitRevision, x, y),
    ).toBe(true);

    hits.reset();
    const beforeDistantChild = host.tree.hitRevision;
    const beforeDistantScene = host.tree.scene.revision;
    far.child(new Box().w(10).h(10)).flush();
    host.tree.flush();
    const layout = host.tree.layout as ThreadedSceneLayout;
    for (let i = 0; i < 200 && !layout.current; i++) await Bun.sleep(5);
    expect(layout.current).toBe(true);
    expect(host.tree.hitRevision).toBeGreaterThan(beforeDistantChild);
    expect(host.tree.hitUnchangedOutsideChanges(beforeDistantScene, beforeDistantChild, x, y)).toBe(
      true,
    );
    await host.draw();
    expect(hits.dump().walked).toBe(0);

    const beforeMove = host.tree.hitRevision;
    far.left(-5).flush();
    host.tree.flush();
    for (let i = 0; i < 200 && !layout.current; i++) await Bun.sleep(5);
    expect(layout.current).toBe(true);
    expect(host.tree.hitRevision).toBeGreaterThan(beforeMove);
    await host.draw();
    expect(host.tree.presentationPath[0]).toBe(far.id);
    host.compare();
  } finally {
    host.dispose();
    storageValues.delete("yore.skia.hitDebug");
    resetHitDebugForTests();
  }
}, 60_000);

for (const [name, transform, scrolled] of [
  ["translated", (box: Box) => box.translate(100, 0), false],
  ["scaled", (box: Box) => box.scale(2), false],
  ["rotated", (box: Box) => box.rotate(45), false],
  ["translated under a scroller", (box: Box) => box.translate(100, 0), true],
] as const) {
  test(`a stationary pointer discovers a child added under a ${name} ancestor`, async () => {
    const holder = transform(
      new Box()
        .absolute()
        .left(10)
        .top(scrolled ? 50 : 10)
        .w(40)
        .h(40)
        .relative()
        .background(Color.rgb(40, 100, 180)),
    );
    const content = new Box()
      .relative()
      .w(190)
      .h(scrolled ? 160 : 80)
      .child(holder);
    const scroller = scrolled ? new Box().w(190).h(80).scrollY().child(content) : null;
    const root = new Window({ frame: { name, width: 220, height: 160 } }).child(
      scroller ?? content,
    );
    const host = fixture(root);
    try {
      await host.draw();
      if (scroller) {
        scroller.scrollTo(0, 30);
        await host.draw();
      }
      const laidOut = host.tree.layout.get(holder.id);
      const point = transformPoint(laidOut.transform, {
        x: laidOut.rect.left + 36,
        y: laidOut.rect.top + 36,
      });
      host.renderer.pointer(host.tree, { type: "move", ...point, pointerId: 92 });
      await host.draw();
      expect(host.tree.presentationPath[0]).toBe(holder.id);

      let presses = 0;
      const child = new Box()
        .absolute()
        .left(0)
        .top(0)
        .w(40)
        .h(40)
        .background(Color.rgb(190, 60, 40))
        .onPointer((event) => {
          if (event.phase === "down") presses++;
        });
      holder.child(child).flush();
      host.tree.flush();
      for (let i = 0; i < 200 && !host.tree.layout.has(child.id); i++) await Bun.sleep(5);
      expect(host.tree.layout.has(child.id)).toBe(true);
      await host.draw();
      expect(host.tree.presentationPath[0]).toBe(child.id);
      host.renderer.pointer(host.tree, { type: "down", ...point, pointerId: 92 });
      host.renderer.pointer(host.tree, { type: "up", ...point, pointerId: 92 });
      expect(presses).toBe(1);
    } finally {
      host.dispose();
    }
  }, 60_000);
}

/** An independent, slightly displaced point forces #pointHit to walk. A
 * stationary hit after a mutation must agree with that fresh walk. The
 * separate hit-debug case above proves the distant-restyle control reuses. */
test("threaded stationary hit reuse agrees with a fresh walk across scene mutations", async () => {
  const base = () =>
    new Box()
      .relative()
      .w(190)
      .h(105)
      .background(Color.rgb(230, 230, 230));
  const tile = () => new Box().absolute().left(0).top(0).w(40).h(40);
  type Case = {
    name: string;
    content: Box;
    pointNode: Box;
    mutate: () => void;
    shift?: { x: number; y: number };
    before?: (host: ReturnType<typeof fixture>) => Promise<void>;
  };
  const cases: Case[] = [];
  {
    const content = base();
    const inner = new Box().relative().w(40).h(40).rotate(15);
    const scaled = new Box().relative().w(60).h(60).scale(1.3).child(inner);
    const holder = new Box().absolute().left(25).top(15).w(70).h(70).translate(30, 0).child(scaled);
    content.child(holder);
    cases.push({
      name: "nested translate scale rotate",
      content,
      pointNode: inner,
      mutate: () => inner.child(tile()),
    });
  }
  {
    const content = base();
    const holder = new Box().absolute().left(20).top(10).w(40).h(40).translate(45, 0).clip();
    content.child(holder);
    cases.push({
      name: "child protrudes beyond translated clip",
      content,
      pointNode: holder,
      shift: { x: 30, y: 0 },
      mutate: () => holder.child(tile().left(40)),
    });
  }
  {
    const content = base();
    const marker = new Box().absolute().left(70).top(20).w(40).h(40);
    content.child(marker);
    cases.push({
      name: "new parent and child in one flush",
      content,
      pointNode: marker,
      mutate: () => content.child(new Box().absolute().left(70).top(20).w(40).h(40).child(tile())),
    });
  }
  {
    const content = base();
    const parent = new Box().absolute().left(30).top(15).w(50).h(50).relative().scale(1.4);
    content.child(parent);
    cases.push({
      name: "grandchild under new scaled parent",
      content,
      pointNode: parent,
      mutate: () => parent.child(new Box().relative().w(40).h(40).child(tile())),
    });
  }
  for (const translated of [false, true]) {
    const content = base();
    const parent = new Box().absolute().left(25).top(15).w(50).h(50).relative();
    if (translated) parent.translate(35, 0);
    const a = tile().background(Color.rgb(170, 40, 40));
    const b = tile().background(Color.rgb(40, 40, 170));
    parent.children([a, b]);
    content.child(parent);
    cases.push({
      name: `overlap z-order ${translated ? "translated send-back" : "plain bring-front"}`,
      content,
      pointNode: a,
      mutate: () => (translated ? b.sendToBack() : a.bringToFront()),
    });
  }
  {
    const content = base();
    const parent = new Box().absolute().left(25).top(15).w(50).h(50).relative();
    const a = tile();
    const b = tile();
    parent.children([a, b]);
    content.child(parent);
    cases.push({
      name: "overlap child-list reorder",
      content,
      pointNode: a,
      mutate: () => parent.children([b, a]),
    });
  }
  {
    const content = base().flexRow();
    const first = new Box().w(70).h(40);
    const second = new Box().w(40).h(40);
    content.children([first, second]);
    cases.push({
      name: "layout-only flex sibling move",
      content,
      pointNode: first,
      shift: { x: 15, y: 0 },
      mutate: () => first.w(25),
    });
  }
  for (const [name, change] of [
    ["unpainted pointer-events", (node: Box) => node.pointerEvents("none")],
    ["unpainted inert", (node: Box) => node.inert()],
    ["unpainted hidden", (node: Box) => node.hidden()],
    ["unpainted move", (node: Box) => node.left(95)],
  ] as const) {
    const content = base();
    const target = tile().left(30).top(15);
    content.child(target);
    cases.push({ name, content, pointNode: target, mutate: () => change(target) });
  }
  for (const [name, initial, change] of [
    [
      "unpainted pointer-events restored",
      (node: Box) => node.pointerEvents("none"),
      (node: Box) => node.pointerEvents("auto"),
    ],
    ["unpainted inert restored", (node: Box) => node.inert(), (node: Box) => node.inert(false)],
    ["unpainted hidden restored", (node: Box) => node.hidden(), (node: Box) => node.hidden(false)],
    ["unpainted move restored", (node: Box) => node.left(95), (node: Box) => node.left(30)],
  ] as const) {
    const content = base();
    const target = tile().left(30).top(15);
    initial(target);
    content.child(target);
    const marker = new Box().absolute().left(30).top(15).w(40).h(40).pointerEvents("none");
    content.child(marker);
    cases.push({ name, content, pointNode: marker, mutate: () => change(target) });
  }
  {
    const content = base();
    const parent = new Box().absolute().left(25).top(15).w(50).h(50).relative();
    const target = tile().translate(25, 0);
    parent.child(target);
    content.child(parent);
    cases.push({
      name: "transformed target removal",
      content,
      pointNode: target,
      mutate: () => parent.children([]),
    });
  }
  {
    const content = base();
    const scroller = new Box().w(150).h(70).scrollY();
    const tall = new Box().relative().w(150).h(160);
    const rotated = new Box().absolute().left(25).top(55).w(40).h(40).relative().rotate(15);
    tall.child(rotated);
    scroller.child(tall);
    content.child(scroller);
    cases.push({
      name: "rotated child in scrolled ancestor",
      content,
      pointNode: rotated,
      before: async (host) => {
        scroller.scrollTo(0, 30);
        await host.draw();
      },
      mutate: () => rotated.child(tile()),
    });
  }
  {
    const content = base();
    const scroller = new Box().w(150).h(70).scrollY();
    const tall = new Box().relative().w(150).h(180);
    const rotated = new Box().absolute().left(25).top(55).w(40).h(40).rotate(15);
    tall.child(rotated);
    scroller.child(tall);
    content.child(scroller);
    cases.push({
      name: "scroll rotated hit away",
      content,
      pointNode: rotated,
      before: async (host) => {
        scroller.scrollTo(0, 30);
        await host.draw();
      },
      mutate: () => scroller.scrollTo(0, 100),
    });
  }
  {
    const content = base();
    const near = tile().left(30).top(15);
    const far = tile().left(110).top(15);
    content.children([near, far]);
    cases.push({
      name: "sibling transform moves under pointer",
      content,
      pointNode: near,
      mutate: () => far.translate(-80, 0),
    });
  }
  {
    const content = base();
    const near = tile().left(30).top(15);
    const far = tile().left(130).top(15);
    content.children([near, far]);
    cases.push({
      name: "distant restyle control",
      content,
      pointNode: near,
      mutate: () => far.background(Color.rgb(40, 130, 200)),
    });
  }
  for (const scenario of cases) {
    const root = new Window({ frame: { name: scenario.name, width: 220, height: 160 } }).child(
      scenario.content,
    );
    const host = fixture(root);
    try {
      await host.draw();
      await scenario.before?.(host);
      const rect = host.tree.layout.get(scenario.pointNode.id).rect;
      let point = {
        x: rect.left + rect.width / 2 + (scenario.shift?.x ?? 0),
        y: rect.top + rect.height / 2 + (scenario.shift?.y ?? 0),
      };
      for (
        let id: WidgetId | null = scenario.pointNode.id;
        id !== null;
        id = host.tree.scene.get(id).parent
      )
        point = transformPoint(host.tree.layout.get(id).transform, point);
      host.renderer.pointer(host.tree, { type: "move", ...point, pointerId: 94 });
      await host.draw();
      scenario.mutate();
      scenario.content.flush();
      await host.draw();
      const reused = host.tree.presentationPath[0];
      host.renderer.pointer(host.tree, {
        type: "move",
        x: point.x + 0.01,
        y: point.y,
        pointerId: 94,
      });
      await host.draw();
      expect(host.tree.presentationPath[0]).toBe(reused);
    } finally {
      host.dispose();
    }
  }
}, 120_000);

test("threaded sparse changes preserve pixels across order, lifetime and geometry changes", async () => {
  const a = new Box()
    .absolute()
    .left(10)
    .top(10)
    .w(55)
    .h(45)
    .background(Color.rgb(210, 30, 50))
    .hover(new Style().background(Color.rgb(250, 190, 30)));
  const b = new Box()
    .absolute()
    .left(35)
    .top(25)
    .w(45)
    .h(40)
    .background(Color.rgb(30, 70, 220));
  const c = new Box()
    .absolute()
    .left(60)
    .top(8)
    .w(35)
    .h(35)
    .background(Color.rgb(30, 190, 80));
  const first = new Box().relative().w(135).h(100).children([a, b, c]);
  const second = new Box().relative().w(135).h(100);
  const root = new Window({ frame: { name: "Changes", width: 220, height: 180 } }).children([
    first,
    second,
  ]);
  const host = fixture(root);
  const culls: boolean[] = [];
  const original = host.tree.painter.paint.bind(host.tree.painter);
  host.tree.painter.paint = (...args) => {
    culls.push(args[5] !== undefined);
    {
      original(...args);
      return;
    }
  };
  const check = async () => {
    await host.draw();
    host.compare();
  };
  try {
    await check();
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(5);
      await check();
    }
    culls.length = 0;
    const hoverRect = host.tree.layout.get(a.id).rect;
    host.renderer.pointer(host.tree, {
      type: "move",
      x: hoverRect.left + 10,
      y: hoverRect.top + 10,
      pointerId: 21,
    });
    await check();
    expect(culls).toContain(true);
    host.renderer.pointerLeave(host.tree, 21);
    await check();
    first.remove(a);
    first.append(a);
    await check(); // reorder
    first.remove(b);
    await check();
    first.append(b);
    await check();
    b.hidden();
    await check();
    b.hidden(false);
    await check();
    a.z(3);
    b.z(5);
    await check();
    b.shadow(Color.rgb(0, 0, 0), 3, 3, 6, 1)
      .left(55)
      .w(55);
    await check();
    second.append(b);
    await check(); // reparent
  } finally {
    host.dispose();
  }
}, 60_000);
