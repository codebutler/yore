#!/usr/bin/env bun
import { environmentOf } from "../sdk/gui/environment.ts";
import { promiseFrom } from "../sdk/std/promise.ts";
import { widgetKernel } from "../sdk/gui/internal/widget-kernel-access.ts";
/** @import {CanvasKit} from "../vendor/canvaskit/canvaskit.cjs" */
/** @import {SkiaTarget} from "../sdk/platform/renderer/skia-renderer.ts" */
/** @import {SceneNode} from "../sdk/platform/renderer/retained-scene.ts" */
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../sdk/platform/font-assets.ts";
// Browser-free host for the production calculator view and input handlers.
import { themePalette, ACCENT_IDS } from "../sdk/platform/theme-palette.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../vendor/canvaskit/canvaskit.cjs";
import { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import { ManualUiScheduler } from "../sdk/platform/ui-scheduler.ts";
import { UiKeyboard } from "../sdk/platform/ui-keyboard.ts";
import { SingleWindowPolicy } from "./renderer/single-window-policy.ts";
import { Window } from "../sdk/gui/internal/widgets/window.ts";
import { Engine } from "../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../apps/calc/view.ts";
import { SkiaText } from "../sdk/platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../sdk/platform/renderer/skia-renderer.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";

assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");

// CanvasKit's wasm compile plus the font read is the expensive part of a
// scenario. Callers (the policy tests, the CI evidence suite) used to spawn a
// fresh `bun` for every scenario, so each one paid that cost again and the
// 2–4s cold start tripped bun's 5s test limit whenever the runner was busy —
// the child was killed and `status` came back null. One process keeps the
// compiled kit and the font bytes, and copies the bytes per scenario because
// the typeface provider takes ownership of the buffer it registers.
/** @type {Promise<{kit:CanvasKit,faces:Record<string,ArrayBuffer>}>|undefined} */
let hostPromise;
/**
 * Compile CanvasKit and read the font bytes once for this process. Scenarios
 * call it themselves; a test harness calls it up front so the one-time cold
 * start is charged to setup instead of to whichever scenario happens to run
 * first.
 */
export function loadCalculatorHost() {
  hostPromise ??= (async () => {
    const kit = await init({
      locateFile: (name) => fileURLToPath(new URL(`../vendor/canvaskit/${name}`, import.meta.url)),
    });
    const faces = Object.fromEntries(
      await Promise.all(
        Object.values(CORE_FONT_FACES).map(
          /** @returns {Promise<[string,ArrayBuffer]>} */ async (asset) => {
            const bytes = new Uint8Array(
              await readFile(new URL(`../${asset.path}`, import.meta.url)),
            );
            return [
              asset.id,
              bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            ];
          },
        ),
      ),
    );
    return { kit, faces };
  })();
  return hostPromise;
}

/** @param {{out:string,scale?:number,scenario?:string,theme?:string,accent?:string}} options */
export async function renderCalculatorScenario({
  out,
  scale = 1,
  scenario = "arithmetic",
  theme = "light",
  accent = "blue",
}) {
  assert.ok(Number.isFinite(scale) && scale > 0 && scale <= 4, "scale must be in (0, 4]");
  assert.ok(
    ["arithmetic", "keyboard", "initial", "frame", "operations"].includes(scenario),
    "scenario must be arithmetic, keyboard, initial, frame, or operations",
  );
  assert.ok(theme === "light" || theme === "dark", "theme must be light or dark");
  const selectedAccent = ACCENT_IDS.find((id) => id === accent);
  assert.ok(selectedAccent, "unknown accent");
  out = resolve(out);
  await mkdir(out, { recursive: true });
  const host = await loadCalculatorHost();
  const kit = host.kit;
  const fontFaces = Object.fromEntries(
    Object.entries(host.faces).map(([id, buffer]) => [id, buffer.slice(0)]),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  const text = new SkiaText(kit, fonts);
  const surface = kit.MakeSurface(Math.round(320 * scale), Math.round(480 * scale));
  if (!surface) {
    text.dispose();
    throw new Error("CPU surface unavailable");
  }
  const palette = themePalette(theme, selectedAccent);
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: CALC_FRAME_OPTIONS });
  const scheduler = new ManualUiScheduler(),
    keyboard = new UiKeyboard();
  /** @type {SkiaTarget} */
  const target = {
    kit,
    surface,
    text,
    palette,
    colorScheme: theme,
    clock: scheduler,
    reducedMotion: true,
    scale,
    left: 16,
    top: 16,
    environment: {
      metrics: {
        viewportWidth: 320,
        viewportHeight: 480,
        containingWidth: 320,
        containingHeight: 480,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: WINDOW_TYPOGRAPHY,
    },
  };
  const assetRoot = fileURLToPath(new URL("../", import.meta.url));
  const environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 320, height: 480, scale }),
        subscribe: () => () => {}, // This CPU target has fixed geometry.
      },
      preferences: {
        read: () => ({ palette, colorScheme: theme, reducedMotion: true }),
        subscribe: () => () => {}, // Preferences are fixed for each scenario.
      },
      scheduler,
      keyboard,
      assets: {
        read: async (path, signal) => {
          const absolute = resolve(assetRoot, path),
            local = relative(assetRoot, absolute);
          if (isAbsolute(local) || local === ".." || local.startsWith("../"))
            throw new Error("Asset is outside the host root");
          return new Uint8Array(await readFile(absolute, { signal }));
        },
      },
      links: {
        open() {
          throw new Error("CPU Calculator link opening is unavailable");
        },
      },
      fonts: {
        ready: (families) =>
          promiseFrom(() => {
            requireNativeFontRoles(fonts, families);
          }),
      },
    },
    (widget, owner) => widgetKernel(widget).mount(renderer, target, owner),
    () => {
      scheduler.dispose();
      keyboard.dispose();
      text.dispose();
      surface.dispose();
    },
  );
  await environment.services.fonts.ready(["ui", "mono", "display"]);
  environment.mount(root);
  assert.equal(environmentOf(root), environment);
  /** @type {Record<string,unknown>[]} */
  const trace = [];
  /** @type {string[]} */
  const frames = [];
  const policy = new SingleWindowPolicy(root, (intent) =>
    trace.push({ type: "frame-intent", intent }),
  );
  policy.restore();
  try {
    const engine = new Engine();
    mountCalc(root, engine);
    windowSystem(root).selectInputLead(true);
    root.flush();
    const tree = renderer.tree(windowSystem(root).frameId());
    assert.ok(tree, "Calculator renderer tree is absent");
    /** @param {string} name */
    const capture = async (name) => {
      root.flush();
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        const png = image.encodeToBytes();
        assert.ok(png?.length);
        await writeFile(join(out, name), png);
        frames.push(name);
      } finally {
        image.delete();
      }
    };
    await capture("initial.png");
    /** @param {(node:SceneNode)=>boolean} predicate */
    const clickNode = (predicate) => {
      /** @type {SceneNode["id"]|undefined} */
      let id;
      tree.scene.walk((node) => {
        if (predicate(node)) id = node.id;
      });
      assert.ok(id !== undefined, "Missing click target");
      const rect = tree.rect(id),
        x = (rect.left + rect.right) / 2,
        y = (rect.top + rect.bottom) / 2;
      /** @type {Array<"move"|"down"|"up">} */
      const events = ["move", "down", "up"];
      for (const type of events) {
        renderer.pointer(tree, { type, x, y });
        trace.push({ type, x, y });
      }
      root.flush();
    };
    if (scenario === "arithmetic") {
      for (const label of ["1", "+", "2", "="]) {
        clickNode((node) => node.kind === "button" && node.state.content.text === label);
      }
      assert.equal(engine.display.get(), "3");
    } else if (scenario === "keyboard") {
      for (const key of ["7", "*", "8", "Enter"]) {
        assert.equal(renderer.key(tree, key), true);
        trace.push({ type: "key", key });
        root.flush();
      }
      assert.equal(engine.display.get(), "56");
    } else if (scenario === "operations") {
      const cases = [
        { name: "decimal", keys: ["1", ".", "2", ".", "5"], expected: "1.25" },
        { name: "negate", keys: ["5", "±"], expected: "-5" },
        { name: "percent", keys: ["2", "5", "%"], expected: "0.25" },
        { name: "pending", keys: ["8", "+"], expected: "8", pending: "+" },
        { name: "chained", keys: ["2", "+", "3", "×", "4", "="], expected: "20" },
        { name: "divide-zero", keys: ["8", "÷", "0", "="], expected: "Error" },
        { name: "clear", keys: ["8", "+", "C"], expected: "0" },
      ];
      for (const sample of cases) {
        clickNode((node) => node.kind === "button" && node.state.content.text === "C");
        for (const label of sample.keys)
          clickNode((node) => node.kind === "button" && node.state.content.text === label);
        assert.equal(engine.display.get(), sample.expected);
        assert.equal(engine.pending.get(), sample.pending ?? null);
        await capture(`${sample.name}.png`);
        /** @type {(string|undefined)[]} */
        const selected = [];
        /** @type {(string|undefined)[]} */
        const labels = [];
        tree.scene.walk((node) => {
          if (node.kind === "button" && node.state.semantics.selected)
            selected.push(node.state.content.text);
          if (node.kind === "text") labels.push(node.state.content.text);
        });
        assert.deepEqual(selected, sample.pending ? [sample.pending] : []);
        assert.ok(
          labels.includes(sample.expected),
          "Rendered label must reflect the engine result",
        );
        trace.push({
          type: "operation-result",
          name: sample.name,
          display: sample.expected,
          selected,
        });
      }
    } else if (scenario === "frame") {
      const original = root.frame();
      policy.setActive(false);
      assert.equal(renderer.key(tree, "7"), false);
      assert.equal(engine.display.get(), "0");
      await capture("inactive.png");
      policy.setActive(true);
      assert.equal(renderer.key(tree, "7"), true);
      root.flush();
      assert.equal(engine.display.get(), "7");
      clickNode((node) => node.kind === "button" && node.state.content.text === "C");
      assert.equal(engine.display.get(), "0");
      root.setGeometry({ left: 24, top: 32 });
      assert.equal(root.frame().left, 24);
      assert.equal(root.frame().top, 32);
      await root.moveTo(original.left, original.top);
      /** @type {Array<[SceneNode["kind"],"collapsed"|"expanded"|"minimized"|"closed"]>} */
      const controls = [
        ["window-collapse", "collapsed"],
        ["window-collapse", "expanded"],
        ["window-minimize", "minimized"],
        ["window-close", "closed"],
      ];
      for (const [control, name] of controls) {
        /** @type {SceneNode["id"]|undefined} */
        let controlId;
        tree.scene.walk((node) => {
          if (node.kind === control) controlId = node.id;
        });
        assert.ok(controlId !== undefined, "Missing frame control");
        const controlRect = tree.rect(controlId);
        renderer.pointer(tree, {
          type: "move",
          x: (controlRect.left + controlRect.right) / 2,
          y: (controlRect.top + controlRect.bottom) / 2,
        });
        await capture(`${name}-hover.png`);
        clickNode((node) => node.kind === control);
        if (name === "collapsed") {
          assert.ok(root.frame().height < original.height);
          assert.equal(root.frame().width, original.width);
        }
        if (name === "expanded") assert.equal(root.frame().height, original.height);
        if (name === "minimized" || name === "closed") {
          assert.equal(windowSystem(root).frameState().visible, false);
          assert.equal(policy.state[name], true);
          assert.equal(renderer.key(tree, "7"), false);
        }
        await capture(`${name}.png`);
        trace.push({
          type: "host-state",
          name,
          state: policy.state,
          frame: windowSystem(root).frameState(),
        });
        if (name === "minimized" || name === "closed") {
          policy.restore();
          assert.equal(windowSystem(root).frameState().visible, true);
          await capture(`${name}-restored.png`);
        }
      }
    }
    await capture("result.png");
    /** @type {Array<{id:SceneNode["id"],kind:SceneNode["kind"]}&Record<string,unknown>>} */
    const nodes = [];
    tree.scene.walk((node) => {
      const { id, ...layout } = tree.layout.get(node.id);
      nodes.push({ id, kind: node.kind, ...layout });
    });
    assert.equal(nodes.filter((node) => node.kind === "button").length, 19);
    const result = {
      scenario,
      theme,
      accent,
      scale,
      display: engine.display.get(),
      frames,
      trace,
      nodes,
      browserGlobals: false,
      hostState: policy.state,
      fonts: CORE_FONT_ASSETS,
    };
    await writeFile(join(out, "result.json"), JSON.stringify(result, null, 2) + "\n");
    await writeFile(
      join(out, "index.html"),
      `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Calculator renderer: ${scenario}</title>
<style>body{font:16px system-ui;margin:24px;background:#f2f6fa;color:#283c78}main{display:flex;flex-wrap:wrap;gap:24px}figure{margin:0}img{width:320px;border:1px solid #bcc8d8}figcaption{padding:8px 0}</style>
<h1>Calculator renderer: ${scenario}</h1><p>Scale ${String(scale)}, ${theme} theme, ${accent} accent. Browser-free CPU rendering. <a href="result.json">Scenario results and input trace</a>.</p>
<main>${frames.map(/** @param {string} name */ (name) => `<figure><a href="${name}"><img src="${name}" alt="Calculator ${name.replace(".png", "")}"></a><figcaption>${name}</figcaption></figure>`).join("\n")}</main></html>\n`,
    );
    return { out, scenario, display: result.display, frames, gallery: "index.html" };
  } finally {
    policy.dispose();
    environment.dispose();
    assert.equal(environment.mountedRoots, 0);
    assert.equal(scheduler.pending, 0);
    assert.equal(text.resourceCount, 0);
  }
}

/** @param {string[]} argv */
function parseArgs(argv) {
  let out = "/tmp/yore-calc",
    scale = 1,
    scenario = "arithmetic",
    theme = "light",
    accent = "blue";
  const args = argv.filter((value) => value !== "--");
  for (let index = 0; index < args.length; index++) {
    const flag = args[index],
      value = args[++index];
    if (flag === "--out" && value) out = value;
    else if (flag === "--scale" && value) scale = Number(value);
    else if (flag === "--scenario" && value) scenario = value;
    else if (flag === "--theme" && value) theme = value;
    else if (flag === "--accent" && value) accent = value;
    else throw new Error(`Unknown or incomplete option ${String(flag)}`);
  }
  return { out, scale, scenario, theme, accent };
}

if (import.meta.main) {
  const summary = await renderCalculatorScenario(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify(summary));
}
