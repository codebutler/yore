import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

// Widget.observeVisibility on Skia: the renderer's IntersectionObserver. A
// lazy tile grid (Glyphs) loads only what comes into view, so Skia must say
// what is in view; it used to say nothing and every tile stayed empty.
test("observed widgets hear whether they meet the scroller's viewport, grown by the margin, as it scrolls", async () => {
  const root = new Box().w(100).h(100).scroll();
  const seen: string[] = [];
  const rows = Array.from({ length: 10 }, (_, i) =>
    new Box()
      .w(100)
      .h(50)
      .flexNone()
      .observeVisibility(
        root,
        20,
        () => seen.push(`show ${String(i)}`),
        () => seen.push(`hide ${String(i)}`),
      ),
  );
  root.flexCol();
  for (const row of rows) root.child(row);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-visibility.test.ts:33: expected kit.MakeSurface(100, 100)",
  );
  const renderer = new SkiaWidgetRenderer();
  root.mount(renderer, {
    kit,
    surface,
    text: new SkiaText(kit, {}),
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    tree.flush();
    await Promise.resolve();
    // Rows 0–1 fill the viewport; row 2 starts at 100, inside the 20px margin.
    expect(seen.filter((s) => s.startsWith("show")).sort()).toEqual(["show 0", "show 1", "show 2"]);
    expect(seen.filter((s) => s.startsWith("hide"))).toHaveLength(7);
    seen.length = 0;
    tree.scrollTo(root.id, 0, 200);
    await Promise.resolve();
    // Now rows 4–5 fill it; 3 and 6 are within the margin; 0–2 left it.
    expect(seen.sort()).toEqual(
      ["hide 0", "hide 1", "hide 2", "show 3", "show 4", "show 5", "show 6"].sort(),
    );
    seen.length = 0;
    tree.flush();
    await Promise.resolve();
    expect(seen).toEqual([]); // nothing changed, nothing reported
  } finally {
    root.dispose();
    surface.delete();
  }
});

// A transform transition moves a box without moving its rect, and asks for no
// scene patch per frame: the observers must still see it (#1991's
// geometryRevision counts transforms).
test("a transform transition that carries an observed box out of view reports it hidden", async () => {
  const root = new Box().w(100).h(100);
  const seen: string[] = [];
  const box = new Box()
    .w(20)
    .h(20)
    .absolute()
    .motion(["transform"], 100, "linear")
    .observeVisibility(
      root,
      0,
      () => seen.push("show"),
      () => seen.push("hide"),
    );
  root.child(box);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-visibility.test.ts:96: expected kit.MakeSurface(100, 100)",
  );
  const renderer = new SkiaWidgetRenderer();
  const clock = { time: 1000, now: () => clock.time };
  root.mount(renderer, {
    kit,
    surface,
    text: new SkiaText(kit, {}),
    palette: themePalette("light"),
    scale: 1,
    clock,
    reducedMotion: false,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    tree.flush();
    await Promise.resolve();
    expect(seen).toEqual(["show"]);
    box.translate(200, 0);
    tree.flush(); // the transition starts where the box was
    await Promise.resolve();
    expect(seen).toEqual(["show"]);
    clock.time += 100;
    tree.flush(); // the transition's end: x 200..220, outside the root
    await Promise.resolve();
    expect(seen).toEqual(["show", "hide"]);
  } finally {
    root.dispose();
    surface.delete();
  }
});

test("dynamically attached, detached, and reattached resize and visibility watchers report changes", async () => {
  const root = new Box().w(100).h(100).scroll().flexCol();
  const resizes: Array<[number, number]> = [];
  const vis: string[] = [];
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-visibility.test.ts: expected kit.MakeSurface(100, 100)",
  );
  const renderer = new SkiaWidgetRenderer();
  root.mount(renderer, {
    kit,
    surface,
    text: new SkiaText(kit, {}),
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    tree.flush();
    await Promise.resolve();
    const child = new Box()
      .w(60)
      .h(40)
      .onResize(({ width, height }) => void resizes.push([width, height]))
      .observeVisibility(
        root,
        0,
        () => vis.push("show"),
        () => vis.push("hide"),
      );
    root.child(child);
    root.flush();
    tree.flush();
    await Promise.resolve();
    expect(resizes).toEqual([[60, 40]]);
    expect(vis).toEqual(["show"]);

    // Taken out, it is hidden; put back with a new size, both watchers re-fire.
    root.remove(child);
    root.flush();
    tree.flush();
    await Promise.resolve();
    child.w(80);
    root.child(child);
    root.flush();
    tree.flush();
    await Promise.resolve();
    expect(resizes).toEqual([
      [60, 40],
      [80, 40],
    ]);
    expect(vis).toEqual(["show", "hide", "show"]);
  } finally {
    root.dispose();
    surface.delete();
  }
});

test("a subtree detached across a scene log miss keeps its descendant resize and visibility watchers on reattach", async () => {
  const root = new Box().w(100).h(100).flexCol();
  const resizes: Array<[number, number]> = [];
  const vis: string[] = [];
  const counter = new Box().w(10).h(10);
  root.child(counter);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-visibility.test.ts: expected kit.MakeSurface(100, 100)",
  );
  const renderer = new SkiaWidgetRenderer();
  root.mount(renderer, {
    kit,
    surface,
    text: new SkiaText(kit, {}),
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    tree.flush();
    await Promise.resolve();

    // Admit wrapper+inner into RetainedScene, detach it, and advance >256 scene revisions
    // before `#syncWatchers` runs so the watcher sync takes its full-seed branch while
    // wrapper (and descendant `inner`) is retained in the scene but detached.
    const inner = new Box()
      .w(50)
      .h(30)
      .onResize(({ width, height }) => void resizes.push([width, height]))
      .observeVisibility(
        root,
        0,
        () => vis.push("show"),
        () => vis.push("hide"),
      );
    const wrapper = new Box().w(50).h(30).child(inner);
    const wrapperSnap = wrapper.snapshot();
    const counterSnap = counter.snapshot();
    tree.scene.apply([{ type: "children", id: root.id, children: [counterSnap, wrapperSnap] }]);
    tree.scene.apply([{ type: "children", id: root.id, children: [counterSnap] }]);
    for (let i = 0; i < 260; i++) {
      tree.scene.apply([
        { type: "layout", id: counter.id, changes: { width: { unit: "px", value: 10 + (i % 2) } } },
      ]);
    }
    tree.flush();
    await Promise.resolve();
    expect(resizes).toEqual([]);
    expect(vis).toEqual([]);

    // Reattach wrapper with its unchanged snapshot (so only root & wrapper are logged, not inner):
    // descendant watchers must still fire.
    root.child(wrapper);
    tree.scene.apply([{ type: "children", id: root.id, children: [counterSnap, wrapperSnap] }]);
    tree.flush();
    await Promise.resolve();
    expect(resizes).toEqual([[50, 30]]);
    expect(vis).toEqual(["show"]);
  } finally {
    root.dispose();
    surface.delete();
  }
});
