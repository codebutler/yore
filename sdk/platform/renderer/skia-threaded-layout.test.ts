// A threaded window through SkiaTree and the renderer's commands (#1974): an
// exact read reaches a layout the tree already asked for, and a worker that
// dies leaves the window laying out on the main thread, not stale.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { bindTestStorage } from "../storage-test-fixture.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { ThreadedSceneLayout } from "./threaded-scene-layout.ts";
import { endLayoutThreads } from "./skia-layout-thread.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

const workers: Worker[] = [];
let release: Array<() => void> = [];
beforeAll(() => {
  // Start from no pooled workers, so every worker here is one this file made.
  endLayoutThreads();
  release = [
    bindTestStorage(new Map([["yore.skia.layoutThread", "always"]])),
    bindModuleWorkerFactory((url) => {
      const worker = new Worker(url, { type: "module" });
      workers.push(worker);
      return worker;
    }),
  ];
});
afterAll(() => {
  endLayoutThreads();
  for (const undo of release) undo();
});

function mountWindow(content: Box | CodeEditor = new Box().w(100).h(40)) {
  const surface = kit.MakeSurface(640, 480)!;
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: { name: "Threaded", width: 480, height: 300 } }).child(content);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 640,
        viewportHeight: 480,
        containingWidth: 640,
        containingHeight: 480,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  return { renderer, tree, mounted, text, surface, root };
}

async function firstLayout(tree: SkiaTree): Promise<void> {
  tree.flush();
  for (let i = 0; i < 400 && !tree.layout.has(tree.scene.rootId); i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  expect(tree.layout.has(tree.scene.rootId)).toBe(true);
}

const resize = (tree: SkiaTree, width: number) =>
  tree.scene.apply([
    { type: "layout", id: tree.scene.rootId, changes: { width: { unit: "px", value: width } } },
  ]);

test("moving a threaded window does not request a new local layout", async () => {
  const { root, tree, mounted, text, surface } = mountWindow();
  try {
    await firstLayout(tree);
    tree.flush();
    const layout = tree.layout as ThreadedSceneLayout;
    const requests = layout.stats.requests;
    for (let step = 1; step <= 8; step++) {
      root.setGeometry({ left: step * 2, top: step * 3 });
      tree.flush();
      expect(root.rect().left).toBe(step * 2);
      expect(root.rect().top).toBe(step * 3);
      expect(layout.stats.requests).toBe(requests);
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("an exact read reaches a layout the tree already asked the worker for", async () => {
  const { renderer, tree, mounted, text, surface } = mountWindow();
  try {
    expect(tree.layout).toBeInstanceOf(ThreadedSceneLayout);
    await firstLayout(tree);
    expect(tree.rect(tree.scene.rootId).width).toBe(480);
    resize(tree, 603);
    tree.flush(); // posted to the worker: the tree's own inputs are now current
    const measured = renderer.command(tree, { type: "measure-layout", id: tree.scene.rootId });
    expect(measured).toMatchObject({ type: "rect", rect: { width: 603 } });
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("a worker that dies with a request outstanding leaves the window current on main", async () => {
  const { tree, mounted, text, surface } = mountWindow();
  try {
    await firstLayout(tree);
    resize(tree, 481);
    tree.flush(); // posted; the worker dies before it answers
    for (const worker of workers)
      worker.onerror?.(new ErrorEvent("error", { message: "worker lost" }));
    await Promise.resolve(); // the host's relayout
    expect(tree.rect(tree.scene.rootId).width).toBe(481);
    expect((tree.layout as ThreadedSceneLayout).stats.failed).toBe("worker lost");
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("a scroll in a threaded window tells visibility observers, though no layout is requested", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => i);
  const seen: string[] = [];
  const scroller = new Box().w(100).h(100).scroll().flexCol();
  for (const i of rows)
    scroller.child(
      new Box()
        .w(100)
        .h(50)
        .flexNone()
        .observeVisibility(
          scroller,
          0,
          () => seen.push(`show ${i}`),
          () => seen.push(`hide ${i}`),
        ),
    );
  const { tree, mounted, text, surface } = mountWindow(scroller);
  try {
    await firstLayout(tree);
    await Promise.resolve();
    seen.length = 0;
    const requests = (tree.layout as ThreadedSceneLayout).stats.requests;
    // An offset that changes by any route (here without scrollTo's own
    // visibility pass): the next flush places the stored nodes elsewhere,
    // which is a geometry change for the observers.
    tree.scrollOffsets.set(scroller.id, { left: 0, top: 200 });
    tree.flush();
    await Promise.resolve();
    expect((tree.layout as ThreadedSceneLayout).stats.requests).toBe(requests);
    // Rows that left the viewport and rows that came in are reported.
    expect(seen).toContain("hide 0");
    expect(seen).toContain("show 5");
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("visibility observers survive unrelated structural updates before a threaded scroll", async () => {
  const seen: string[] = [];
  const scroller = new Box().w(100).h(100).scroll().flexCol();
  for (let i = 0; i < 10; i++)
    scroller.child(
      new Box()
        .w(100)
        .h(50)
        .flexNone()
        .observeVisibility(
          scroller,
          0,
          () => seen.push(`show ${i}`),
          () => seen.push(`hide ${i}`),
        ),
    );
  const footer = new Box().w(100).h(20);
  const content = new Box().flexCol().children([scroller, footer]);
  const { tree, mounted, text, surface } = mountWindow(content);
  try {
    await firstLayout(tree);
    await Promise.resolve();
    seen.length = 0;
    for (let i = 0; i < 3; i++) {
      footer.replaceChildren([new Box().w(10 + i).h(10)]);
      mounted.flush();
      tree.flush();
      await Promise.resolve();
    }
    expect(seen).toEqual([]);
    tree.scrollOffsets.set(scroller.id, { left: 0, top: 200 });
    tree.flush();
    await Promise.resolve();
    expect(seen).toContain("hide 0");
    expect(seen).toContain("show 5");

    const footerSeen: string[] = [];
    const footerWatch = new Box()
      .w(10)
      .h(10)
      .observeVisibility(
        footer,
        0,
        () => footerSeen.push("show"),
        () => footerSeen.push("hide"),
      );
    footer.replaceChildren([footerWatch]);
    mounted.flush();
    tree.flush();
    for (let i = 0; i < 400 && !tree.layout.has(footerWatch.id); i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    await Promise.resolve();
    expect(footerSeen).toContain("show");
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("paint-only threaded updates reuse scroll metrics until hit geometry changes", async () => {
  const scroller = new Box().w(100).h(100).scroll().flexCol();
  const child = new Box().w(100).h(150).flexNone();
  scroller.child(child);
  const { tree, mounted, text, surface } = mountWindow(scroller);
  try {
    await firstLayout(tree);
    const before = tree.scrollMetrics(scroller.id);
    child.background(Color.rgb(40, 50, 60));
    mounted.flush();
    tree.flush();
    expect(tree.scrollMetrics(scroller.id)).toBe(before);
    const layout = tree.layout as ThreadedSceneLayout;
    for (let i = 0; i < 400 && !layout.current; i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect(tree.scrollMetrics(scroller.id)).toBe(before);

    child.h(210);
    mounted.flush();
    tree.flush();
    for (
      let i = 0;
      i < 400 && tree.scrollMetrics(scroller.id).scrollHeight === before.scrollHeight;
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    const after = tree.scrollMetrics(scroller.id);
    expect(after.scrollHeight).toBeGreaterThan(before.scrollHeight);
    expect(after).not.toBe(before);
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("a threaded editor updates its cached scroll range after two document growths", async () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i}`).join("\n");
  const editor = new CodeEditor().doc(lines(30)).grow();
  const { renderer, tree, mounted, text, surface, root } = mountWindow(editor);
  try {
    await firstLayout(tree);
    root.reveal(false);
    renderer.draw(tree);
    for (const count of [60, 90]) {
      const previous = tree.documentScroller(editor.id)?.scrollExtent?.height ?? 0;
      editor.doc(lines(count));
      mounted.flush();
      for (
        let i = 0;
        i < 400 && (tree.documentScroller(editor.id)?.scrollExtent?.height ?? 0) <= previous;
        i++
      ) {
        renderer.draw(tree);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const extent = tree.documentScroller(editor.id)?.scrollExtent;
      expect(extent?.height).toBeGreaterThan(previous);
      expect(tree.scrollMetrics(editor.id).scrollHeight).toBe(extent!.height);
    }
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("painting newly attached scroll children waits for the layout worker", async () => {
  const scroller = new Box().w(100).h(100).scroll().flexCol();
  const first = new Box().w(100).h(150).flexNone();
  scroller.child(first);
  const { renderer, tree, mounted, text, surface, root } = mountWindow(scroller);
  try {
    await firstLayout(tree);
    root.reveal(false);
    renderer.draw(tree);
    const previousPicture = tree.cachedPicture;
    expect(previousPicture).not.toBeNull();
    const before = tree.scrollMetrics(scroller.id).scrollHeight;
    const added = Array.from({ length: 129 }, () => new Box().w(100).h(12).flexNone());
    scroller.replaceChildren([first, ...added]);
    mounted.flush();
    tree.flush();
    const layout = tree.layout as ThreadedSceneLayout;
    const settles = layout.stats.settles;
    expect(layout.has(added[0]!.id)).toBe(false);
    renderer.draw(tree);
    expect(layout.stats.settles).toBe(settles);
    expect(tree.cachedPicture).toBe(previousPicture);
    expect(tree.painter.scrollMetrics(scroller.id)?.scrollHeight).toBe(before);
    for (let i = 0; i < 400 && !layout.has(added[0]!.id); i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect(layout.has(added[0]!.id)).toBe(true);
    renderer.draw(tree);
    expect(tree.cachedPicture).not.toBe(previousPicture);
    expect(tree.scrollMetrics(scroller.id).scrollHeight).toBeGreaterThan(before);
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("a bulk picture hold expires during continuous scene edits", async () => {
  const scroller = new Box().w(100).h(100).scroll().flexCol();
  const first = new Box().w(100).h(12).flexNone();
  scroller.child(first);
  const { renderer, tree, mounted, text, surface, root } = mountWindow(scroller);
  try {
    await firstLayout(tree);
    root.reveal(false);
    renderer.draw(tree);
    const previousPicture = tree.cachedPicture;
    expect(previousPicture).not.toBeNull();
    const added = Array.from({ length: 129 }, () => new Box().w(100).h(12).flexNone());
    scroller.replaceChildren([first, ...added]);
    const layout = tree.layout as ThreadedSceneLayout;
    const settles = layout.stats.settles;
    for (let frame = 0; frame < 8; frame++) {
      first.background(Color.rgb(40 + frame, 50, 60));
      mounted.flush();
      tree.flush();
      renderer.draw(tree);
      expect(tree.cachedPicture).toBe(previousPicture);
      expect(layout.stats.settles).toBe(settles);
    }
    first.background(Color.rgb(44, 50, 60));
    mounted.flush();
    tree.flush();
    renderer.draw(tree);
    expect(layout.stats.settles).toBeGreaterThan(settles);
    expect(tree.cachedPicture).not.toBe(previousPicture);
  } finally {
    mounted.unmount();
    text.dispose();
    surface.delete();
  }
}, 60_000);

test("viewport culling follows threaded scroll projection and a later worker delta", async () => {
  const make = (unculled: boolean) => {
    const rows = Array.from({ length: 300 }, (_, i) =>
      new Box()
        .w(120)
        .h(20)
        .flexNone()
        .background(Color.rgb(i % 255, 80, 100)),
    );
    const scroller = new Box().w(160).h(100).scrollY().flexCol().children(rows);
    const f = mountWindow(scroller);
    f.tree.visible = true;
    if (unculled) {
      const paint = f.tree.painter.paint.bind(f.tree.painter);
      f.tree.painter.paint = (...args) => {
        args[7] = false;
        return paint(...args);
      };
    }
    return { ...f, rows, scroller };
  };
  const a = make(false),
    b = make(true);
  const settled = async (f: typeof a) => {
    f.mounted.flush();
    f.tree.flush();
    for (let i = 0; i < 400 && !(f.tree.layout as ThreadedSceneLayout).current; i++)
      await Bun.sleep(25);
    expect((f.tree.layout as ThreadedSceneLayout).current).toBe(true);
  };
  const pixels = (f: typeof a) => {
    f.renderer.draw(f.tree);
    return f.surface.getCanvas().readPixels(0, 0, {
      width: 640,
      height: 480,
      colorType: kit.ColorType.RGBA_8888,
      alphaType: kit.AlphaType.Unpremul,
      colorSpace: kit.ColorSpace.SRGB,
    });
  };
  try {
    await firstLayout(a.tree);
    await firstLayout(b.tree);
    for (const top of [0, 40, 100, 200]) {
      a.tree.scrollTo(a.scroller.id, 0, top);
      b.tree.scrollTo(b.scroller.id, 0, top);
      await settled(a);
      await settled(b);
      expect(pixels(a)).toEqual(pixels(b));
      await Bun.sleep(0);
    }
    a.rows[0]!.h(60);
    b.rows[0]!.h(60);
    await settled(a);
    await settled(b);
    expect(pixels(a)).toEqual(pixels(b));
  } finally {
    for (const f of [a, b]) {
      f.mounted.dispose();
      f.text.dispose();
      f.surface.dispose();
    }
  }
}, 60_000);
