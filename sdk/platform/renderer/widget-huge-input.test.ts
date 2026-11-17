import { propertyAt } from "../../std/record.ts";
import { promiseFrom } from "../../std/promise.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// Counts beat stopwatch thresholds on the shared CI host. Native addText is
// intercepted BEFORE CanvasKit can shape a catastrophic paragraph; only the
// gate's own budget exception can match an explicit, issue-linked exemption.
import { afterAll, afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import * as Toolkit from "../../gui/toolkit.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { withTableUpdates } from "../../gui/internal/widgets/table.ts";
import { StructuralInputLimitError } from "../../gui/internal/widgets/structural-input-limit-error.ts";
import { DESIGNER_CONTROLS } from "../../wren/generated/designer/index.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { nativeWorkerHost } from "../native/worker-host.ts";
import { bindAudioMedia, createAudioMedia } from "../media.ts";
import { UiEnvironment } from "../ui-environment.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";
import { HUGE_INPUT_EXEMPTIONS } from "./widget-huge-input-exemptions.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const surface = requireFixture(
  kit.MakeSurface(320, 200),
  "widget-huge-input.test.ts:34: expected kit.MakeSurface(320, 200)",
);
afterAll(() => {
  surface.dispose();
});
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
  NODE_CAP = 256,
  WALL_CAP = 30_000,
  TEST_TIMEOUT = 60_000;
// A spreadsheet realizes a two-dimensional cell viewport (802 scene nodes; 926 widget nodes),
// unlike list/block windowing (62/35). DockLayout rebuilds its ten-item
// control during construction (345 insertions, 193 live nodes). All caps
// reject 1,000 realized rows.
const nodeCap = (name: string) => (name === "Sheet" ? 960 : name === "DockLayout" ? 384 : NODE_CAP);
async function waitFor(label: string, ready: () => boolean, timeoutMs = 15_000) {
  const deadline = performance.now() + timeoutMs;
  while (!ready()) {
    if (performance.now() >= deadline)
      throw new Error(`${label} timed out after ${String(timeoutMs)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
async function withinDeadline<T>(task: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${String(timeoutMs)} ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
// oxlint-disable-next-line typescript/unbound-method
const originalBuilder = kit.ParagraphBuilder.MakeFromFontCollection;
// Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
// oxlint-disable-next-line typescript/unbound-method
const originalInsert = WidgetNode.prototype.insert;
let activeCleanup: (() => Promise<void>) | undefined;
function restorePatches() {
  kit.ParagraphBuilder.MakeFromFontCollection = originalBuilder;
  WidgetNode.prototype.insert = originalInsert;
}
afterEach(async () => {
  try {
    await activeCleanup?.();
  } finally {
    restorePatches();
  }
});
class BudgetExceeded extends Error {
  constructor(
    readonly budget: "shaped" | "nodes",
    readonly count: number,
  ) {
    super(`${budget}: ${String(count)}`);
  }
}
const observed = new Set<string>();
const records: object[] = [];
const expectedCases = new Set<string>();
const completedCases = new Set<string>();
const metrics = {
  viewportWidth: 320,
  viewportHeight: 200,
  containingWidth: 320,
  containingHeight: 200,
  fontSize: 14,
  characterWidth: 7,
  safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
};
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
function fill(widget: Toolkit.Widget, value: string) {
  return promiseFrom(() => {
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
    else if (widget instanceof Toolkit.AudioPlayer || widget instanceof Toolkit.VideoPlayer)
      widget.source(value);
    else if (widget instanceof Toolkit.Console) {
      widget.appendEntries({ kind: "stdout", text: value });
      // The transcript timer starts on mount; wait and assert there below.
    } else widget.text(value);
    // text() is a public inherited API even on containers and surfaces. This
    // automatically exercises new registry entries, including their text face.
  });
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
      cells: Object.fromEntries(labels.map((s, i) => [`A${String(i + 1)}`, { v: s }])),
      cols: {},
      rows: {},
      images: [],
    }),
  ListView: (widget, labels) =>
    (widget as Toolkit.ListView).rows(labels.map((s, i) => ({ id: i, label: s }))),
  DataTable: (widget, labels) =>
    (widget as Toolkit.DataTable)
      .columns([{ id: "name", header: "Name" }])
      .data(labels.map((s) => ({ id: s, cells: [s] }))),
  Table: (widget, labels) => {
    withTableUpdates(widget as Toolkit.Table, () => {
      for (const s of labels) (widget as Toolkit.Table).body().row().cell(s);
    });
  },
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
const labels = Array.from({ length: 100_000 }, (_, i) => `Row ${String(i)}`);

async function run(
  name: string,
  value: string,
  label: string,
  populate?: (widget: Toolkit.Widget) => void,
) {
  let shaped = 0,
    capacityRefusal = false,
    retiring = false;
  const inserted = new Set<WidgetNode>();
  const cap = nodeCap(name);
  WidgetNode.prototype.insert = function (child, index) {
    if (!retiring) {
      inserted.add(child);
      if (inserted.size > cap) throw new BudgetExceeded("nodes", inserted.size);
    }
    return originalInsert.call(this, child, index);
  };
  kit.ParagraphBuilder.MakeFromFontCollection = (...args: Parameters<typeof originalBuilder>) => {
    const builder = originalBuilder(...args);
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
      if (text.includes("Paragraph too large to display")) capacityRefusal = true;
      add(text);
    };
    return builder;
  };
  // Other widgets keep their worker stub: this gate measures the render
  // thread. Rich editing needs a real worker before it can present a document;
  // terminal output likewise needs its desktop worker scope below.
  const unbind = bindModuleWorkerFactory(
    name === "RichTextEditor"
      ? (url) => new Worker(url, { type: "module" })
      : () =>
          ({
            postMessage() {},
            terminate() {},
            onmessage: null,
            onerror: null,
            onmessageerror: null,
          }) as unknown as Worker,
  );
  const releaseWorkers = name === "TerminalSurface" ? bindWorkerHost(nativeWorkerHost) : undefined;
  let audioSource: string | null = null;
  const releaseAudio =
    name === "AudioPlayer"
      ? bindAudioMedia((source) => {
          audioSource = source;
          return {
            currentTime: 0,
            duration: 0,
            play: async () => {},
            pause() {},
            seek() {},
            setVolume() {},
            setPlaybackRate() {},
            dispose() {},
          };
        })
      : undefined;
  const text = new SkiaText(
    kit,
    {
      faces: { gate: face },
      stacks: {
        ui: ["gate"],
        mono: ["gate"],
        code: ["gate"],
        prose: ["gate"],
        workbench: ["gate"],
      },
      documentFamilies: { "Times New Roman": ["gate"], Arial: ["gate"] },
    },
    { missingGlyphs: () => {} },
  );
  let rootToDispose: Toolkit.Widget | undefined;
  let mounted: ReturnType<Toolkit.Widget["mount"]> | undefined;
  let environment: UiEnvironment | undefined;
  let keyboard: UiKeyboard | undefined;
  let scheduler: ManualUiScheduler | undefined;
  let cleaned = false;
  const cleanup = async () => {
    if (isCleaned()) return;
    cleaned = true;
    activeCleanup = undefined;
    retiring = true;
    const errors: unknown[] = [];
    const attempt = (dispose: () => void) => {
      try {
        dispose();
      } catch (error) {
        errors.push(error);
      }
    };
    const attemptAsync = async (dispose: () => Promise<unknown> | undefined) => {
      try {
        await dispose();
      } catch (error) {
        errors.push(error);
      }
    };
    attempt(() => mounted?.dispose());
    attempt(() => environment?.dispose());
    attempt(() => rootToDispose?.dispose());
    for (const node of inserted)
      attempt(() => {
        node.dispose();
      });
    await attemptAsync(() => withinDeadline(text.layoutsSettled(), "text layout retirement"));
    attempt(() => {
      text.dispose();
    });
    attempt(() => keyboard?.dispose());
    attempt(() => scheduler?.dispose());
    attempt(() => releaseAudio?.());
    await attemptAsync(() =>
      releaseWorkers ? withinDeadline(releaseWorkers(), "terminal worker retirement") : undefined,
    );
    await attemptAsync(() =>
      environment
        ? withinDeadline(environment.retirement.settled(), "rich editing retirement")
        : undefined,
    );
    await attemptAsync(() => withinDeadline(unbind(), "renderer worker retirement"));
    attempt(restorePatches);
    if (errors.length) throw new AggregateError(errors, `${name}/${label} cleanup failed`);
  };
  const isCleaned = () => cleaned;
  activeCleanup = cleanup;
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
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      if (!(error instanceof BudgetExceeded)) throw error;
      expect(
        exemption(name, label, error.budget),
        `${name}/${label}/${phase}: ${error.message}`,
      ).toBeDefined();
      observed.add(`${name}/${label}/${error.budget}`);
    } else {
      expect(shaped).toBeLessThanOrEqual(CHAR_CAP);
      expect(nodes).toBeLessThanOrEqual(cap);
    }
  };
  try {
    const Class = (Toolkit as unknown as Record<string, new () => Toolkit.Widget>)[name];
    const widget = new Class().w(320).h(200).scrollY();
    const root =
      widget instanceof Toolkit.MarkdownView
        ? new Toolkit.Box().w(320).h(200).scrollY().child(widget.h(Toolkit.autoLength()))
        : widget;
    if (widget instanceof Toolkit.MarkdownView) widget.virtualizeIn(root);
    rootToDispose = root;
    if (populate) populate(widget);
    else await fill(widget, value);
    if (isCleaned()) return;
    const renderer = new SkiaWidgetRenderer();
    let videoPaints = 0;
    let videoSource: string | undefined;
    const target: SkiaTarget = {
      kit,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: true,
      clock: { now: () => 0 },
      // The host fixture accepts the exact hostile source and supplies a
      // decoded frame. Codec/network behavior belongs to the host; the real
      // CanvasKit painter must still sample and draw the video surface.
      videoMedia:
        name === "VideoPlayer"
          ? {
              available: () => true,
              create: () => {
                const frame = requireFixture(
                  kit.MakeImage(
                    {
                      width: 2,
                      height: 2,
                      colorType: kit.ColorType.RGBA_8888,
                      alphaType: kit.AlphaType.Unpremul,
                      colorSpace: kit.ColorSpace.SRGB,
                    },
                    new Uint8Array([
                      255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255,
                    ]),
                    8,
                  ),
                  "widget-huge-input.test.ts:384: expected kit.MakeImage( { width: 2, height: 2, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }, new U",
                );
                return {
                  sync(content) {
                    videoSource = content.mediaSource;
                  },
                  command() {},
                  image() {
                    videoPaints++;
                    return frame;
                  },
                  presented() {},
                  dispose() {
                    frame.delete();
                  },
                };
              },
            }
          : undefined,
      audioMedia: name === "AudioPlayer" ? createAudioMedia : undefined,
      editingHost:
        name === "RichTextEditor"
          ? {
              keyboardPlatform: "other" as const,
              readClipboard: () => null,
              writeClipboard: () => true,
              textInput: () => {},
            }
          : undefined,
      environment: { metrics, typography: { family: "ui", size: 14 } },
    };
    if (widget instanceof Toolkit.RichTextEditor) {
      keyboard = new UiKeyboard();
      scheduler = new ManualUiScheduler();
      environment = new UiEnvironment(
        {
          geometry: {
            read: () => ({ width: 320, height: 200, scale: 1 }),
            subscribe: () => () => {},
          },
          preferences: {
            read: () => ({
              palette: themePalette("light"),
              colorScheme: "light",
              reducedMotion: true,
            }),
            subscribe: () => () => {},
          },
          keyboard,
          scheduler,
          assets: { read: () => fixturePromise(() => new Uint8Array()) },
          fonts: { ready: async () => {} },
          links: { open: () => {} },
        },
        (node, owner, options) => node.mount(renderer, target, owner, options),
      );
      mounted = environment.mount(root);
    } else mounted = root.mount(renderer, target);
    if (widget instanceof Toolkit.RichTextEditor) {
      renderer.draw(renderer.tree(root.id));
      try {
        await withinDeadline(widget.checkpointHtml(), "rich editing checkpoint");
      } catch (error) {
        report("rich preparation (paint blocked)", error, renderer.tree(root.id).scene.size);
        return;
      }
      if (label === "text") expect(capacityRefusal).toBe(true);
      mounted.flush();
    }
    if (widget instanceof Toolkit.TerminalSurface) {
      // text() is merely an inherited label. Feed the terminal's real VT
      // worker and require a final marker in its visible grid before paint.
      const port = renderer.tree(root.id).terminal(widget.id);
      renderer.draw(renderer.tree(root.id));
      await waitFor("terminal initial grid", () => port.session.grid !== null);
      const marker = `YORE_GATE_END_${label}`;
      widget.write(new TextEncoder().encode(`${value}\r\n${marker}`));
      await waitFor("terminal final hostile-input grid", () =>
        (port.session.grid?.lines ?? []).some((line) =>
          line
            .map((cell) => cell.text)
            .join("")
            .includes(marker),
        ),
      );
    }
    if (widget instanceof Toolkit.Console) {
      // The transcript batch starts only after mount. Never certify an
      // empty Console whose hostile entry is still queued.
      for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
      if (isCleaned()) return;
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
        // A retained display list can replay the sampled video frame without
        // calling image() again. Keep the sample count across both draws;
        // the pixel assertion below still checks each presented frame.
        if (name === "VideoPlayer") surface.getCanvas().clear(kit.TRANSPARENT);
        expect(renderer.draw(tree)).toBe(true);
        if (name === "VideoPlayer") {
          expect(videoSource).toBe(value);
          expect(videoPaints).toBeGreaterThan(0);
          const painted = surface.makeImageSnapshot();
          try {
            expect(
              Array.from(
                requireFixture(
                  painted.readPixels(160, 100, {
                    width: 1,
                    height: 1,
                    colorType: kit.ColorType.RGBA_8888,
                    alphaType: kit.AlphaType.Unpremul,
                    colorSpace: kit.ColorSpace.SRGB,
                  }),
                  "widget-huge-input.test.ts:512: expected painted.readPixels(160, 100, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.",
                ),
              ),
            ).toEqual([255, 0, 0, 255]);
          } finally {
            painted.delete();
          }
        }
        // An audio transport has no picture; its source is intentionally
        // passed through unshaped. The native draw still realizes the host.
        if (phase === "first" && widget instanceof Toolkit.AudioPlayer)
          expect(audioSource).toBe(value);
      } catch (error) {
        failure = error;
      }
      report(phase, failure, tree.scene.size);
    }
    expect(countNodes(root.snapshot())).toBeLessThanOrEqual(cap);
  } catch (error) {
    if (error instanceof StructuralInputLimitError) {
      expect(label).toBe("rows");
      expect(error.widget).toBe(name);
      expect(error.count).toBe(labels.length);
      expect(error.limit).toBeLessThan(labels.length);
      records.push({ name, label, phase: "input-limit", count: error.count, limit: error.limit });
      return;
    }
    // Eager construction may hit the node guard before mounting. The small
    // control still paints, but full-input scroll is blocked by this failure.
    if (mounted) throw error;
    report("construction (scroll blocked)", error);
  } finally {
    await cleanup();
  }
}

function widgetCase(name: string, label: string, execute: () => Promise<void>) {
  const key = `${name}/${label}`;
  expectedCases.add(key);
  test(
    `${name}: ${label}`,
    async () => {
      await execute();
      completedCases.add(key);
    },
    TEST_TIMEOUT,
  );
}

for (const design of controls) {
  for (const [label, value] of Object.entries(samples))
    widgetCase(design.widget, label, () => run(design.widget, value, label));
  const adapter = propertyAt(rowAdapters, design.widget);
  const listRows = design.rows.filter((row) => row.kind === "list");
  if (adapter || listRows.length)
    for (const [label, data] of [
      ["row-control", labels.slice(0, 10)],
      ["rows", labels],
    ] as const)
      widgetCase(design.widget, label, () =>
        run(design.widget, "", label, (widget) => {
          if (adapter) adapter(widget, data);
          else
            for (const row of listRows) {
              const setter: unknown = Reflect.get(widget, row.setter);
              expect(typeof setter).toBe("function");
              if (typeof setter !== "function") throw new Error(`Missing row setter ${row.setter}`);
              setter.call(widget, data);
            }
        }),
      );
}

test("budget tripwires reject new growth and never exempt unrelated crashes", async () => {
  // A synthetic case calls the native entry point directly. Real widgets may
  // become bounded without making this tripwire test obsolete.
  {
    expect(
      run("Text", "", "synthetic-overrun", () => {
        const fonts = kit.FontCollection.Make();
        const builder = kit.ParagraphBuilder.MakeFromFontCollection(
          new kit.ParagraphStyle({ textStyle: {} }),
          fonts,
        );
        try {
          builder.addText("x".repeat(CHAR_CAP + 1));
        } finally {
          builder.delete();
          fonts.delete();
        }
      }),
    ).rejects.toThrow("shaped: 32769");
    await Promise.resolve();
  }
  {
    expect(
      run("Box", "", "synthetic-rows", (widget) => {
        for (let row = 0; row < 1000; row++) widget.child(new Toolkit.Text(String(row)));
      }),
    ).rejects.toThrow("nodes: 257");
    await Promise.resolve();
  }
  // Compare the original method identity; this assertion does not invoke a detached method.
  // oxlint-disable-next-line typescript/unbound-method
  expect(kit.ParagraphBuilder.MakeFromFontCollection).toBe(originalBuilder);
  // Compare the original method identity; this assertion does not invoke a detached method.
  // oxlint-disable-next-line typescript/unbound-method
  expect(WidgetNode.prototype.insert).toBe(originalInsert);
  const failure = new Error("unexpected renderer failure");
  {
    expect(
      run("Text", "", "line", () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    await Promise.resolve();
  }
});

test("inventory, fixture sizes and exemptions are real and specific", () => {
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
    const reviewBy = Date.parse(`${entry.reviewBy}T23:59:59Z`);
    expect(Number.isFinite(reviewBy)).toBe(true);
    if (Date.now() > reviewBy)
      console.warn(
        `[widgets-huge-input] Review #${String(entry.issue)}: ${entry.widget} (due ${entry.reviewBy})`,
      );
    for (const label of entry.cases) {
      const key = `${entry.widget}/${label}/${entry.budget}`;
      expect(keys.has(key), `duplicate ${key}`).toBe(false);
      keys.add(key);
    }
  }
});
afterAll(() => {
  // Inventory-only filters and single-case retries have no evidence about
  // exemptions in skipped cases. Only a complete matrix can retire entries.
  if ([...expectedCases].every((key) => completedCases.has(key)))
    for (const entry of HUGE_INPUT_EXEMPTIONS)
      for (const label of entry.cases) {
        const key = `${entry.widget}/${label}/${entry.budget}`;
        expect(observed.has(key), `Remove obsolete exemption ${key}`).toBe(true);
      }
  const debugStorageHost: { readonly localStorage?: Storage } = globalThis;
  if (
    process.env.YORE_WIDGET_GATE_DEBUG === "1" ||
    debugStorageHost.localStorage?.getItem("yore.widgets.hugeInputDebug") === "1"
  )
    console.log("[widgets-huge-input]", JSON.stringify(records));
});
