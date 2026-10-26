// Counts beat stopwatch thresholds on the shared CI host. Native addText is
// intercepted BEFORE CanvasKit can shape a catastrophic paragraph; only the
// gate's own budget exception can match an explicit, expiring exemption.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import * as Toolkit from "../../gui/toolkit.ts";
import { RecordingRenderer, WidgetNode } from "../../gui/widget-kernel.ts";
import { withTableUpdates } from "../../gui/internal/widgets/table.ts";
import { DESIGNER_CONTROLS } from "../../wren/generated/designer/index.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { SceneLayout } from "./scene-layout.ts";
import { RetainedScene } from "./retained-scene.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { HUGE_INPUT_EXEMPTIONS } from "./widget-huge-input-exemptions.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const surface = kit.MakeSurface(320, 200)!;
afterAll(() => surface.dispose());
const controls = DESIGNER_CONTROLS.filter((design) => !design.tray);
const binary =
  String.fromCharCode(...Array.from({ length: 256 }, (_, i) => i)) + "\v\f\u2028lone\rCR\nend";
const line = "x".repeat(100) + "\n";
const samples = {
  control: "A short control line\nSecond line",
  binary,
  line: "x".repeat(100_000),
  text: line.repeat(Math.ceil((10 * 1024 * 1024) / line.length)).slice(0, 10 * 1024 * 1024),
};
const CHAR_CAP = 32_768,
  NODE_CAP = 1024,
  WALL_CAP = 2000;
class BudgetExceeded extends Error {
  constructor(
    readonly budget: "shaped" | "nodes",
    readonly count: number,
  ) {
    super(`${budget}: ${count}`);
  }
}
const observed = new Set<string>();
const records: object[] = [];
const metrics = {
  viewportWidth: 320,
  viewportHeight: 200,
  containingWidth: 320,
  containingHeight: 200,
  fontSize: 14,
  characterWidth: 7,
  safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
};
const layoutOnly = new Set(
  HUGE_INPUT_EXEMPTIONS.filter((e) => e.budget === "native-host").map((e) => e.widget),
);
function exemption(name: string, label: string, budget: string) {
  return HUGE_INPUT_EXEMPTIONS.find(
    (e) => e.widget === name && e.budget === budget && e.cases.includes(label),
  );
}
function countNodes(node: RenderSnapshot): number {
  return 1 + node.children.reduce((n, child) => n + countNodes(child), 0);
}
function scrollIds(node: RenderSnapshot): WidgetId[] {
  const own = node.state.layout.overflowY;
  return [
    ...(own === "auto" || own === "scroll" ? [node.id] : []),
    ...node.children.flatMap(scrollIds),
  ];
}
async function fill(widget: Toolkit.Widget, value: string) {
  if (widget instanceof Toolkit.CodeEditor) widget.doc(value);
  else if (
    widget instanceof Toolkit.TextArea ||
    widget instanceof Toolkit.Input ||
    widget instanceof Toolkit.SearchField
  )
    widget.value(value);
  else if (widget instanceof Toolkit.MarkdownView)
    widget.document(Toolkit.styledDocument([{ kind: "paragraph", text: Toolkit.run(value) }]));
  else if (widget instanceof Toolkit.RichTextEditor)
    widget.setHtml(`<pre>${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>`);
  else if (widget instanceof Toolkit.Console) {
    widget.appendEntries({ kind: "stdout", text: value });
    // Console publishes on a timer; actually exercise the transcript, not an
    // empty console with a pending append. Do not wait for a 100K-line drain.
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  } else widget.text(value);
  // text() is a public inherited API even on containers and surfaces. This
  // automatically exercises new registry entries, including their text face.
}
const rowAdapters: Record<string, (widget: Toolkit.Widget, labels: string[]) => void> = {
  DocumentTabs: (widget, labels) =>
    (widget as Toolkit.DocumentTabs).tabs(labels.map((s) => ({ id: s, title: s }))),
  PropertyGrid: (widget, labels) =>
    (widget as Toolkit.PropertyGrid).sections([
      { id: "all", specs: labels.map((s) => ({ key: s, label: s, kind: "text" as const })) },
    ]),
  ToolPalette: (widget, labels) =>
    (widget as Toolkit.ToolPalette).groups([
      { items: labels.map((s) => ({ id: s, label: s, icon: "file" })) },
    ]),
  Sheet: (widget, labels) =>
    (widget as Toolkit.Sheet).document({
      version: 1,
      cells: Object.fromEntries(labels.map((s, i) => [`A${i + 1}`, { v: s }])),
      cols: {},
      rows: {},
      images: [],
    }),
  ListView: (widget, labels) => (widget as Toolkit.ListView).options(labels),
  DataTable: (widget, labels) =>
    (widget as Toolkit.DataTable)
      .columns([{ id: "name", header: "Name" }])
      .data(labels.map((s) => ({ id: s, cells: [s] }))),
  Table: (widget, labels) =>
    withTableUpdates(widget as Toolkit.Table, () => {
      for (const s of labels) (widget as Toolkit.Table).body().row().cell(s);
    }),
  Tree: (widget, labels) =>
    (widget as Toolkit.Tree).nodes(labels.map((s) => ({ id: s, label: s }))),
  ColumnBrowser: (widget, labels) =>
    (widget as Toolkit.ColumnBrowser).columns([
      { id: "root", label: "Root", items: labels.map((s) => ({ id: s, label: s })) },
    ]),
  IconGrid: (widget, labels) => {
    for (const s of labels) (widget as Toolkit.IconGrid).tile(new Toolkit.Text(s), { id: s });
  },
  Repeater: (widget, labels) => {
    for (const s of labels) widget.child(new Toolkit.Text(s));
  },
  MarkdownView: (widget, labels) =>
    (widget as Toolkit.MarkdownView).document(
      Toolkit.styledDocument(labels.map((s) => ({ kind: "paragraph", text: Toolkit.run(s) }))),
    ),
};
const labels = Array.from({ length: 100_000 }, (_, i) => `Row ${i}`);

async function run(
  name: string,
  value: string,
  label: string,
  populate?: (widget: Toolkit.Widget) => void,
) {
  let shaped = 0,
    retiring = false;
  const inserted = new Set<WidgetNode>();
  const original = kit.ParagraphBuilder.MakeFromFontCollection;
  const insert = WidgetNode.prototype.insert;
  WidgetNode.prototype.insert = function (child, index) {
    if (!retiring) {
      inserted.add(child);
      if (inserted.size > NODE_CAP) throw new BudgetExceeded("nodes", inserted.size);
    }
    return insert.call(this, child, index);
  };
  kit.ParagraphBuilder.MakeFromFontCollection = (...args: Parameters<typeof original>) => {
    const builder = original(...args);
    const add = builder.addText.bind(builder);
    builder.addText = (text: string) => {
      // Root disposal may flush queued patches. Retire cheaply after an
      // intentional budget abort; teardown pixels are never asserted.
      if (retiring) {
        add(text.slice(0, 256));
        return;
      }
      shaped += text.length;
      if (shaped > CHAR_CAP) throw new BudgetExceeded("shaped", shaped);
      add(text);
    };
    return builder;
  };
  // Leave worker measurements pending: this gate measures the render thread.
  // Protocol, replies and retirement have their own skia-measure-thread tests.
  const unbind = bindModuleWorkerFactory(
    () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as unknown as Worker,
  );
  const text = new SkiaText(
    kit,
    { ui: face, mono: face, code: face, prose: face, workbench: face },
    { missingGlyphs: () => {} },
  );
  let rootToDispose: Toolkit.Widget | undefined;
  let mounted: ReturnType<Toolkit.Widget["mount"]> | undefined;
  let scene: RetainedScene | undefined;
  let layout: SceneLayout | undefined;
  let started = performance.now();
  const report = (phase: string, error?: unknown, nodes = 0) => {
    const ms = performance.now() - started;
    records.push({
      name,
      label,
      phase,
      shaped,
      nodes,
      inserted: inserted.size,
      ms,
      ...(error instanceof BudgetExceeded ? { exceeded: error.budget, count: error.count } : {}),
    });
    expect(ms, `${name}/${label}/${phase} wall time`).toBeLessThan(WALL_CAP);
    if (error !== undefined) {
      if (!(error instanceof BudgetExceeded)) throw error;
      expect(
        exemption(name, label, error.budget),
        `${name}/${label}/${phase}: ${error.message}`,
      ).toBeDefined();
      observed.add(`${name}/${label}/${error.budget}`);
    } else {
      expect(shaped).toBeLessThanOrEqual(CHAR_CAP);
      expect(nodes).toBeLessThanOrEqual(NODE_CAP);
    }
  };
  try {
    const Class = (Toolkit as unknown as Record<string, new () => Toolkit.Widget>)[name]!;
    const widget = new Class().w(320).h(200).scrollY();
    const root =
      widget instanceof Toolkit.MarkdownView
        ? new Toolkit.Box().w(320).h(200).scrollY().child(widget.h(Toolkit.autoLength()))
        : widget;
    if (widget instanceof Toolkit.MarkdownView) widget.virtualizeIn(root);
    rootToDispose = root;
    if (populate) populate(widget);
    else await fill(widget, value);
    if (layoutOnly.has(name)) {
      const renderer = new RecordingRenderer();
      mounted = root.mount(renderer, "gate");
      scene = new RetainedScene(root.snapshot());
      layout = new SceneLayout();
      const environment = {
        metrics,
        typography: { family: "ui" as const, size: 14 },
        measureText: (value: string, style: Parameters<SkiaText["measure"]>[1], width?: number) =>
          text.measure(value, style, width),
      };
      layout.flush(scene, environment);
      report("first-layout", undefined, layout.size);
      started = performance.now();
      shaped = 0;
      inserted.clear();
      renderer.emit({ type: "scroll", id: root.id, left: 0, top: 160, width: 320, height: 1000 });
      root.flush();
      for (const batch of renderer.batches) scene.apply(batch);
      layout.flush(scene, { ...environment, scrollOffset: () => ({ left: 0, top: 160 }) });
      report("scroll-layout", undefined, layout.size);
      observed.add(`${name}/${label}/native-host`);
    } else {
      const renderer = new SkiaWidgetRenderer();
      mounted = root.mount(renderer, {
        kit,
        surface,
        text,
        scale: 1,
        palette: themePalette("light"),
        reducedMotion: true,
        clock: { now: () => 0 },
        environment: { metrics, typography: { family: "ui", size: 14 } },
      });
      if (widget instanceof Toolkit.Console) {
        // The transcript batch starts only after mount. Never certify an
        // empty Console whose hostile entry is still queued.
        for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
        expect(
          widget.childNodes[0]?.childNodes.some((node) => node.state.content.text === value),
        ).toBe(true);
      }
      const tree = renderer.tree(root.id);
      for (const phase of ["first", "scroll"]) {
        let failure: unknown;
        try {
          if (phase === "scroll") {
            started = performance.now();
            shaped = 0;
            inserted.clear();
            // Scroll the actual owner, including composite widgets' nested
            // scrollers. A root-only scroll would leave Console/ListView idle.
            for (const id of scrollIds(root.snapshot())) tree.scrollTo(id, 160, 160);
          }
          expect(renderer.draw(tree)).toBe(true);
        } catch (error) {
          failure = error;
        }
        report(phase, failure, tree.scene.size);
      }
      expect(countNodes(root.snapshot())).toBeLessThanOrEqual(NODE_CAP);
    }
  } catch (error) {
    // Eager construction may hit the node guard before mounting. The small
    // control still paints, but full-input scroll is blocked by this failure.
    if (mounted) throw error;
    report("construction (scroll blocked)", error);
  } finally {
    retiring = true;
    try {
      mounted?.dispose();
      rootToDispose?.dispose();
      for (const node of inserted) node.dispose();
      layout?.dispose();
      scene?.dispose();
      text.dispose();
    } finally {
      unbind();
      kit.ParagraphBuilder.MakeFromFontCollection = original;
      WidgetNode.prototype.insert = insert;
    }
  }
}

for (const design of controls) {
  for (const [label, value] of Object.entries(samples))
    test(`${design.widget}: ${label}`, () => run(design.widget, value, label));
  const adapter = rowAdapters[design.widget];
  const listRows = design.rows.filter((row) => row.kind === "list");
  if (adapter || listRows.length)
    for (const [label, data] of [
      ["row-control", labels.slice(0, 10)],
      ["rows", labels],
    ] as const)
      test(`${design.widget}: ${label}`, () =>
        run(design.widget, "", label, (widget) => {
          if (adapter) adapter(widget, data);
          else
            for (const row of listRows) {
              const setter = Reflect.get(widget, row.setter);
              expect(typeof setter).toBe("function");
              setter.call(widget, data);
            }
        }));
}

test("budget tripwires reject new growth and never exempt unrelated crashes", async () => {
  await expect(run("Text", samples.line, "control")).rejects.toThrow("Text/control/first");
  const failure = new Error("unexpected renderer failure");
  await expect(
    run("Text", "", "line", () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
});

test("inventory, fixture sizes and exemptions are real, specific and time-boxed", () => {
  expect(controls.length).toBeGreaterThan(60);
  expect(new TextEncoder().encode(samples.text).length).toBe(10 * 1024 * 1024);
  expect(samples.line).toHaveLength(100_000);
  expect(labels).toHaveLength(100_000);
  for (const character of ["\v", "\f", "\u2028", "\r"]) expect(samples.binary).toContain(character);
  const keys = new Set<string>();
  for (const entry of HUGE_INPUT_EXEMPTIONS) {
    expect(controls.some((control) => control.widget === entry.widget)).toBe(true);
    expect(entry.issue).toBeGreaterThan(0);
    expect(entry.reason.length).toBeGreaterThan(20);
    expect(Date.now(), `Review #${entry.issue}: ${entry.widget}`).toBeLessThan(
      Date.parse(`${entry.reviewBy}T23:59:59Z`),
    );
    for (const label of entry.cases) {
      const key = `${entry.widget}/${label}/${entry.budget}`;
      expect(keys.has(key), `duplicate ${key}`).toBe(false);
      keys.add(key);
      expect(observed.has(key), `Remove obsolete exemption ${key}`).toBe(true);
    }
  }
});
afterAll(() => {
  if (
    process.env.YORE_WIDGET_GATE_DEBUG === "1" ||
    globalThis.localStorage?.getItem("yore.widgets.hugeInputDebug") === "1"
  )
    console.log("[widgets-huge-input]", JSON.stringify(records));
});
