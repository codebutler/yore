import { required as requireFixture } from "../../std/testing/required.ts";
import { calculatedLength, percent, px } from "../../gui/internal/widgets/widget.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { signal } from "../../std/signal.ts";
import type { LayoutState, Length, RenderPatch } from "./types.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Stack } from "../../gui/internal/widgets/stack.ts";
import { hexColor } from "../../gui/internal/widgets/widget.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function mountGrid(root: Box) {
  const surface = requireFixture(
    kit.MakeSurface(400, 200),
    "skia-grid.test.ts:25: expected kit.MakeSurface(400, 200)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 400,
        viewportHeight: 200,
        containingWidth: 400,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(root.id);
  return {
    renderer,
    surface,
    text,
    tree,
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("real Skia grid rejects malformed auto-fill batches before scene mutation", () => {
  const retained = new Box().flow("column").w(20).h(10);
  const root = new Box().flow("grid").w(200).gridAutoColumns(80).child(retained);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    const revision = tree.scene.revision;
    const rootWidth = tree.scene.get(root.id).state.layout.width;
    const retainedRect = tree.rect(retained.id);
    for (const field of ["autoColumnsMin", "autoFillColumnWidth"] as const)
      for (const value of [0, -1, NaN, Infinity, -Infinity]) {
        const changes = Object.create({ [field]: value }) as Partial<LayoutState>;
        const patches: readonly RenderPatch[] = [
          { type: "layout", id: root.id, changes: { width: { unit: "px", value: 240 } } },
          { type: "layout", id: root.id, changes },
        ];
        expect(() => renderer.apply(tree, patches)).toThrow(
          `${field} must be finite and greater than zero`,
        );
        expect(tree.scene.revision).toBe(revision);
        expect(tree.scene.get(root.id).state.layout.width).toEqual(rootWidth);
        expect(tree.rect(retained.id)).toEqual(retainedRect);
      }

    const inserted = new Box().flow("grid").gridAutoFill(40).snapshot();
    Reflect.deleteProperty(inserted.state.layout, "autoFillColumnWidth");
    Object.setPrototypeOf(inserted.state.layout, { autoFillColumnWidth: 0 });
    expect(() =>
      renderer.apply(tree, [{ type: "children", id: root.id, children: [inserted] }]),
    ).toThrow("autoFillColumnWidth must be finite and greater than zero");
    expect(tree.scene.revision).toBe(revision);
    expect(tree.scene.has(inserted.id)).toBeFalse();

    renderer.apply(tree, [
      {
        type: "layout",
        id: root.id,
        changes: { autoColumnsMin: undefined, autoFillColumnWidth: 50 },
      },
    ]);
    expect(tree.scene.get(root.id).state.layout).toMatchObject({
      autoColumnsMin: undefined,
      autoFillColumnWidth: 50,
    });
  } finally {
    dispose();
  }
});

test("real Skia grid retains spans, intrinsic rows and nested flex/grid through relayout", () => {
  const a = new Box().flow("column").h(20),
    b = new Box().flow("column").h(40);
  const nestedA = new Box().flow("column").h(10),
    nestedB = new Box().flow("column").h(10);
  const nested = new Box().flow("grid").gridColumns(2).gap(2).grow().child(nestedA).child(nestedB);
  const row = new Box()
    .flow("row")
    .h(10)
    .gap(2)
    .child(new Box().flow("column").w(20).h(10))
    .child(nested);
  const spanning = new Box().flow("column").h(30).colSpan(3).child(row);
  const label = new Text("tall").minW(0).size(30).lineHeight(1);
  const root = new Box()
    .flow("grid")
    .gridColumns(4)
    .w(220)
    .p(8)
    .gap(4)
    .child(a)
    .child(b)
    .child(spanning)
    .child(label);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(a.id)).toMatchObject({ left: 8, top: 8, width: 48, height: 20 });
    expect(tree.rect(b.id)).toMatchObject({ left: 60, top: 8, width: 48, height: 40 });
    expect(tree.rect(spanning.id)).toMatchObject({ left: 8, top: 52, width: 152, height: 30 });
    expect(tree.rect(label.id)).toMatchObject({ left: 164, top: 52, width: 48, height: 30 });
    expect(tree.rect(nested.id).width).toBe(130);
    expect(tree.rect(nestedA.id).width).toBe(64);
    expect(tree.rect(nestedB.id).left - tree.rect(nestedA.id).right).toBe(2);
    expect(tree.rect(root.id).height).toBe(90);
    const identity = tree.scene.get(spanning.id);
    root.w(300);
    root.flush();
    expect(tree.rect(a.id).width).toBe(68);
    expect(tree.rect(spanning.id).width).toBe(212);
    expect(tree.scene.get(spanning.id)).toBe(identity);
    label.size(50).text("changed");
    root.flush();
    expect(tree.rect(label.id).height).toBe(50);
    expect(tree.rect(root.id).height).toBe(110);
    root.replaceChildren([spanning, a, b, label]);
    root.flush();
    expect(tree.rect(spanning.id)).toMatchObject({ top: 8, left: 8 });
    expect(tree.rect(a.id)).toMatchObject({ top: 8, left: 224 });
    expect(tree.rect(b.id)).toMatchObject({ top: 42, left: 8 });
    expect(tree.rect(label.id)).toMatchObject({ top: 42, left: 80 });
    expect(tree.scene.get(spanning.id)).toBe(identity);
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("real Skia grid applies reactive tracks and explicit/implicit row updates", () => {
  const tracks = signal<readonly Length[]>([
    { unit: "px", value: 60 },
    { unit: "percent", value: 25 },
    { unit: "fraction", value: 1 },
  ]);
  const children = Array.from({ length: 7 }, () => new Box().flow("column"));
  const root = new Box()
    .flow("grid")
    .w(300)
    .gap(10)
    .bindGridTracks(tracks)
    .gridRows([
      { unit: "px", value: 20 },
      { unit: "px", value: 30 },
    ])
    .gridAutoRows(40);
  for (const child of children) root.child(child);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    const identity = tree.scene.get(children[0].id);
    expect(children.slice(0, 3).map((child) => tree.rect(child.id).width)).toEqual([60, 75, 145]);
    expect(tree.rect(children[3].id)).toMatchObject({ top: 30, height: 30 });
    expect(tree.rect(children[6].id)).toMatchObject({ top: 70, height: 40 });
    root.w(400);
    root.flush();
    expect(children.slice(0, 3).map((child) => tree.rect(child.id).width)).toEqual([60, 100, 220]);
    tracks.set([
      { unit: "fraction", value: 1 },
      { unit: "fraction", value: 1 },
    ]);
    root.gridRows([]).gridAutoRows(25);
    root.flush();
    expect(tree.rect(children[0].id)).toMatchObject({ width: 195, height: 25 });
    expect(tree.rect(children[6].id)).toMatchObject({ top: 105, height: 25 });
    expect(tree.rect(root.id).height).toBe(130);
    expect(tree.scene.get(children[0].id)).toBe(identity);
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("calculated percentage tracks use the definite grid content box through resize", () => {
  const a = new Box().flow("column").h(10),
    b = new Box().flow("column").h(10),
    c = new Box().flow("column").h(10),
    d = new Box().flow("column").h(10);
  const root = new Box()
    .flow("grid")
    .w("50%")
    .h(100)
    .p(10)
    .border(hexColor("#000"), 2)
    .gridTracks([calculatedLength(percent(50), "subtract", px(10)), { unit: "fraction", value: 1 }])
    .gridRows([calculatedLength(percent(50), "subtract", px(5)), { unit: "fraction", value: 1 }])
    .child(a)
    .child(b)
    .child(c)
    .child(d);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(root.id)).toMatchObject({ width: 200, height: 100 });
    expect(tree.rect(a.id)).toMatchObject({ left: 12, top: 12, width: 78, height: 10 });
    expect(tree.rect(b.id)).toMatchObject({ left: 90, top: 12, width: 98, height: 10 });
    expect(tree.rect(c.id)).toMatchObject({ left: 12, top: 45, width: 78, height: 10 });
    root.w(300).h(140);
    root.flush();
    expect(tree.rect(a.id)).toMatchObject({ width: 128, height: 10 });
    expect(tree.rect(b.id)).toMatchObject({ left: 140, width: 148 });
    expect(tree.rect(c.id)).toMatchObject({ top: 65, width: 128, height: 10 });
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("a calculated track in an explicitly sized nested grid uses its own content box", () => {
  const a = new Box().flow("column").h(10),
    b = new Box().flow("column").h(10);
  const nested = new Box()
    .flow("grid")
    .w("50%")
    .gridTracks([calculatedLength(percent(50), "subtract", px(5)), { unit: "fraction", value: 1 }])
    .child(a)
    .child(b);
  const root = new Box()
    .flow("grid")
    .w(300)
    .gridTracks([
      { unit: "px", value: 200 },
      { unit: "px", value: 100 },
    ])
    .child(nested);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(nested.id).width).toBe(100);
    expect(tree.rect(a.id).width).toBe(45);
    expect(tree.rect(b.id)).toMatchObject({ left: 45, width: 55 });
  } finally {
    dispose();
  }
});

test("calculated percentage tracks use the final intrinsic grid size", () => {
  const a = new Box().flow("column").w(20).h(10);
  const b = new Box().flow("column").w(40).h(10);
  const root = new Box()
    .flow("grid")
    .w("max-content")
    .gridTracks([calculatedLength(percent(50), "add", px(10)), { unit: "max-content" }])
    .child(a)
    .child(b);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(root.id).width).toBe(60);
    expect(tree.rect(a.id)).toMatchObject({ left: 0, width: 20 });
    expect(tree.rect(b.id)).toMatchObject({ left: 40, width: 40 });
    root.w(120);
    root.flush();
    expect(tree.rect(root.id).width).toBe(120);
    root.w("max-content");
    root.flush();
    expect(tree.rect(root.id).width).toBe(60);
    expect(tree.rect(b.id).left).toBe(40);
    root.w(160);
    root.flush();
    expect(tree.rect(root.id).width).toBe(160);
  } finally {
    dispose();
  }
});

test("real grid aligns tracks and items and clears retained alignment", () => {
  const a = new Box().flow("column").h(10),
    b = new Box().flow("column").h(10).alignSelf("end");
  const root = new Box()
    .flow("grid")
    .w(200)
    .h(100)
    .gridTracks([
      { unit: "px", value: 40 },
      { unit: "px", value: 40 },
    ])
    .gridRows([{ unit: "px", value: 30 }])
    .gap(10)
    .justify("center")
    .alignContent("center")
    .layout({ align: "center" })
    .child(a)
    .child(b);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(a.id)).toMatchObject({ left: 55, top: 45, width: 40, height: 10 });
    expect(tree.rect(b.id)).toMatchObject({ left: 105, top: 55, width: 40, height: 10 });
    root.justify("between").alignContent("end");
    root.flush();
    expect(tree.rect(a.id)).toMatchObject({ left: 0, top: 80 });
    expect(tree.rect(b.id)).toMatchObject({ left: 160, top: 90 });
    root.layout({ justify: undefined, contentAlign: undefined, align: undefined });
    b.alignSelf("auto");
    root.flush();
    expect(tree.rect(a.id)).toMatchObject({ left: 0, top: 0 });
    expect(tree.rect(b.id)).toMatchObject({ left: 50, top: 0 });
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("grid placement follows hidden and detached children without losing identity", () => {
  const a = new Box().flow("column").h(10),
    b = new Box().flow("column").h(20),
    c = new Box().flow("column").h(30);
  const root = new Box().flow("grid").gridColumns(2).w(100).gap(4).child(a).child(b).child(c);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    const identity = tree.scene.get(a.id);
    expect(tree.rect(c.id)).toMatchObject({ left: 0, top: 24 });
    a.hidden();
    root.flush();
    expect(tree.rect(b.id)).toMatchObject({ left: 0, top: 0 });
    expect(tree.rect(c.id)).toMatchObject({ left: 52, top: 0 });
    a.hidden(false);
    root.flush();
    expect(tree.rect(c.id)).toMatchObject({ left: 0, top: 24 });
    root.replaceChildren([b, c]);
    root.flush();
    expect(tree.rect(c.id)).toMatchObject({ left: 52, top: 0 });
    root.replaceChildren([a, b, c]);
    root.flush();
    expect(tree.rect(c.id)).toMatchObject({ left: 0, top: 24 });
    expect(tree.scene.get(a.id)).toBe(identity);
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

for (const flexible of [false, true]) {
  test(`native auto-fill ${flexible ? "flexible" : "fixed"} tracks resize without changing parentage`, () => {
    const children = Array.from({ length: 5 }, () => new Box().flow("column").h(10));
    const root = new Box().flow("grid").w(300).p(10).gap(10);
    if (flexible) root.gridAutoColumns(80);
    else root.gridAutoFill(80);
    for (const child of children) root.child(child);
    const { renderer, tree, dispose } = mountGrid(root);
    const references = JSON.parse(
      readFileSync(
        new URL("../../../scripts/renderer/fixtures/grid-autofill-dom.json", import.meta.url),
        "utf8",
      ),
    ) as {
      flexible: boolean;
      sizes: {
        width: number;
        rects: { left: number; top: number; width: number; height: number }[];
      }[];
    }[];
    const compareDom = (width: number) => {
      const reference = requireFixture(
        requireFixture(
          references.find((entry) => entry.flexible === flexible),
          "skia-grid.test.ts:392: expected references .find((entry) => entry.flexible === flexible)",
        ).sizes.find((entry) => entry.width === width),
        "skia-grid.test.ts:392: expected references .find((entry) => entry.flexible === flexible)! .sizes.find((entry) => entry.width === width)",
      );
      expect(reference.rects).toHaveLength(children.length);
      children.forEach((child, index) => {
        const actual = tree.rect(child.id);
        for (const field of ["left", "top", "width", "height"] as const)
          expect(Math.abs(actual[field] - reference.rects[index][field])).toBeLessThanOrEqual(1);
      });
    };
    try {
      renderer.draw(tree);
      compareDom(300);
      const identity = tree.scene.get(children[0].id);
      const width = tree.rect(children[0].id).width;
      expect(width).toBeCloseTo(flexible ? 260 / 3 : 80, 0);
      expect(tree.rect(children[3].id)).toMatchObject({ left: 10, top: 30 });
      expect(tree.scene.get(root.id).children).toEqual(children.map((child) => child.id));
      root.w(200);
      root.flush();
      compareDom(200);
      expect(tree.rect(children[0].id).width).toBe(flexible ? 85 : 80);
      expect(tree.rect(children[2].id)).toMatchObject({ left: 10, top: 30 });
      root.w(70);
      root.flush();
      compareDom(70);
      expect(tree.rect(children[0].id).width).toBe(80);
      expect(tree.rect(children[1].id)).toMatchObject({ left: 10, top: 30 });
      root.w(300).replaceChildren([children[0]]);
      root.flush();
      // Auto-fill retains empty tracks: a single child does not take all space.
      expect(tree.rect(children[0].id).width).toBeCloseTo(flexible ? 260 / 3 : 80, 0);
      root.gridCols(2);
      root.flush();
      expect(tree.rect(children[0].id).width).toBe(135);
      expect(tree.scene.get(children[0].id)).toBe(identity);
      renderer.draw(tree);
    } finally {
      dispose();
    }
  });
}

test("max-content tracks use intrinsic text width through resize and content changes", () => {
  const label = new Text("Name").size(20).lineHeight(1).minW(0);
  const value = new Box().flow("column").minW(0).h(10);
  const root = new Box()
    .flow("grid")
    .w(300)
    .h(100)
    .gap(10)
    .gridTracks([{ unit: "max-content" }, { unit: "fraction", value: 1 }])
    .gridAutoRows("max-content")
    .child(label)
    .child(value);
  const { renderer, tree, text, dispose } = mountGrid(root);
  const references = JSON.parse(
    readFileSync(
      new URL("../../../scripts/renderer/fixtures/grid-max-content-dom.json", import.meta.url),
      "utf8",
    ),
  ) as {
    rects: { left: number; top: number; width: number; height: number }[];
  }[];
  const compareDom = (index: number) => {
    [label, value].forEach((child, childIndex) => {
      const actual = tree.rect(child.id),
        expected = references[index].rects[childIndex];
      for (const field of ["left", "top", "width", "height"] as const)
        expect(Math.abs(actual[field] - expected[field])).toBeLessThanOrEqual(1);
    });
  };
  const measuredWidth = (content: string) =>
    text.measure(content, { family: "ui", size: 20, lineHeight: 1 }).width;
  try {
    renderer.draw(tree);
    compareDom(0);
    const initial = measuredWidth("Name");
    expect(tree.rect(label.id).width).toBeCloseTo(initial, 0);
    expect(tree.rect(label.id).height).toBe(20);
    expect(tree.rect(value.id).left).toBeCloseTo(initial + 10, 0);
    expect(tree.rect(value.id).width).toBeCloseTo(290 - initial, 0);
    root.w(200);
    root.flush();
    compareDom(1);
    expect(tree.rect(label.id).width).toBeCloseTo(initial, 0);
    label.text("Longer name");
    root.flush();
    compareDom(2);
    const longer = measuredWidth("Longer name");
    expect(tree.rect(label.id).width).toBeCloseTo(longer, 0);
    expect(tree.rect(value.id).left).toBeCloseTo(longer + 10, 0);
    root.w(40);
    root.flush();
    compareDom(3);
    expect(tree.rect(label.id).width).toBeCloseTo(longer, 0);
    root.w(200).gridTracks([
      { unit: "fraction", value: 1 },
      { unit: "fraction", value: 1 },
    ]);
    root.flush();
    expect(tree.rect(label.id).width).toBe(95);
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("grid row height follows wrapped text and returns to one line after resize", () => {
  const label = new Text("alpha beta").size(20).lineHeight(1).minW(0);
  const below = new Box().flow("column").h(10);
  const root = new Box().flow("grid").gridColumns(1).w(48).gap(4).child(label).child(below);
  const { renderer, tree, text, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(label.id)).toMatchObject({ width: 48, height: 40 });
    expect(tree.rect(below.id).top).toBe(44);
    expect(tree.rect(root.id).height).toBe(54);
    expect(text.intrinsic("alpha beta", { size: 20, lineHeight: 1 })).toEqual({
      minWidth: 40,
      maxWidth: 80,
    });
    root.w(100);
    root.flush();
    expect(tree.rect(label.id)).toMatchObject({ width: 100, height: 20 });
    expect(tree.rect(below.id).top).toBe(24);
    root.w(48);
    label.nowrap();
    root.flush();
    expect(tree.rect(label.id).height).toBe(20);
    label.normalWhitespace();
    root.flush();
    expect(tree.rect(label.id).height).toBe(40);
    renderer.draw(tree);
  } finally {
    dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("min-content automatic rows follow wrapped content without stretching into spare height", () => {
  const label = new Text("alpha beta").size(20).lineHeight(1).minW(0).minH(0);
  const below = new Box().flow("column").h(10);
  const root = new Box()
    .flow("grid")
    .gridColumns(1)
    .w(48)
    .h(120)
    .gap(4)
    .gridAutoRows("min-content")
    .child(label)
    .child(below);
  const { renderer, tree, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    expect(tree.rect(label.id)).toMatchObject({ width: 48, height: 40 });
    expect(tree.rect(below.id)).toMatchObject({ top: 44, height: 10 });
    root.w(100);
    root.flush();
    expect(tree.rect(label.id).height).toBe(20);
    expect(tree.rect(below.id).top).toBe(24);
    root.gridAutoRows(30);
    root.flush();
    expect(tree.rect(label.id).height).toBe(30);
    expect(tree.rect(below.id).top).toBe(34);
    root.gridAutoRows("min-content");
    root.flush();
    expect(tree.rect(label.id).height).toBe(20);
    expect(tree.rect(below.id).top).toBe(24);
    renderer.draw(tree);
  } finally {
    dispose();
  }
});

test("min-content columnTracks and rowTracks wrap text and update on content and track changes", () => {
  const label = new Text("alpha beta").size(20).lineHeight(1).minW(0).minH(0);
  const value = new Text("detail").size(20).lineHeight(1).minW(0).minH(0);
  const below = new Box().flow("column").h(10);
  const root = new Box()
    .flow("grid")
    .gridTracks([{ unit: "min-content" }, { unit: "fraction", value: 1 }])
    .gridRows([{ unit: "min-content" }, { unit: "min-content" }])
    .w(200)
    .h(120)
    .gap(4)
    .child(label)
    .child(value)
    .child(below);
  const { renderer, tree, text, dispose } = mountGrid(root);
  try {
    renderer.draw(tree);
    // "alpha beta": min-content = 40px ("alpha"), max-content = 80px.
    // Col 0 takes 40px -> text wraps to 2 lines (40px tall) and row 0 does not stretch.
    expect(tree.rect(label.id)).toMatchObject({ left: 0, top: 0, width: 40, height: 40 });
    expect(tree.rect(value.id)).toMatchObject({ left: 44, top: 0, width: 156, height: 40 });
    expect(tree.rect(below.id)).toMatchObject({ left: 0, top: 44, width: 40, height: 10 });

    // Resize container: min-content col stays 40px, 1fr col shrinks.
    root.w(120);
    root.flush();
    expect(tree.rect(label.id)).toMatchObject({ width: 40, height: 40 });
    expect(tree.rect(value.id)).toMatchObject({ left: 44, width: 76 });

    // Content change grows and shrinks the min-content column and updates row height.
    root.w(180);
    label.text("alphabetical");
    root.flush();
    expect(tree.rect(label.id)).toMatchObject({ width: 96, height: 20 });
    expect(tree.rect(value.id)).toMatchObject({ left: 100, width: 80 });
    expect(tree.rect(below.id)).toMatchObject({ top: 24, width: 96, height: 10 });

    // Switching away from min-content tracks restores flexible distribution.
    root.gridTracks([
      { unit: "fraction", value: 1 },
      { unit: "fraction", value: 1 },
    ]);
    root.w(240);
    root.flush();
    expect(tree.rect(label.id).width).toBe(118);
    expect(tree.rect(value.id)).toMatchObject({ left: 122, width: 118 });
    renderer.draw(tree);
  } finally {
    dispose();
  }
  expect(text.resourceCount).toBe(0);
});

test("Stack widget layers overlapping children in Skia paint and hit order", () => {
  const bottom = new Box().background(hexColor("#cc2222"));
  const top = new Box().background(hexColor("#2244cc"));
  const stack = new Stack().w(80).h(50).child(bottom).child(top);
  const root = new Box().flow("column").p(10).w(120).h(90).child(stack);
  const { renderer, surface, tree, dispose } = mountGrid(root);
  const pixelAt = (x: number, y: number) =>
    Array.from(
      requireFixture(
        surface.getCanvas().readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "expected pixel",
      ),
    );
  try {
    renderer.draw(tree);
    expect(tree.rect(stack.id)).toMatchObject({ left: 10, top: 10, width: 80, height: 50 });
    expect(tree.rect(bottom.id)).toMatchObject({ left: 10, top: 10, width: 80, height: 50 });
    expect(tree.rect(top.id)).toMatchObject({ left: 10, top: 10, width: 80, height: 50 });
    // Top child paints over bottom child.
    expect(pixelAt(40, 30)).toEqual([34, 68, 204, 255]);
    // Hiding the top layer reveals the bottom layer.
    top.hidden(true);
    root.flush();
    renderer.draw(tree);
    expect(pixelAt(40, 30)).toEqual([204, 34, 34, 255]);
  } finally {
    dispose();
  }
});
