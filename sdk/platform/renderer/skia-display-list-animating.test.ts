import { required as requireFixture } from "../../std/testing/required.ts";
// A display-list root (the taskbar, the desktop, a popover) whose painter
// animates one small node used to repaint its whole tree every frame: the
// taskbar repainted 1440x28 to pulse a 6x6 tray dot (frame-cost Task 2,
// docs/perf/2026-11-skia-output-damage.md). The root now keeps its picture,
// draws it clipped out of the animating nodes' extents, and paints only those
// extents directly. Every frame here is compared with a forced direct paint
// of the same tree at the same clock time.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Progress } from "../../gui/internal/widgets/progress.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import {
  paintTraceEnabled,
  setPaintTraceEnabled,
  type PaintTraceFrame,
} from "./skia-paint-trace.ts";
import type { PaintState } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

interface PaintTraceGlobal {
  frames(): PaintTraceFrame[];
  reset(): void;
}
const trace = () =>
  requireFixture(
    (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint,
    "skia-display-list-animating.test.ts:39: expected (globalThis as { yoreSkiaPaint?: PaintTraceGlobal }).yoreSkiaPaint",
  );

afterEach(() => {
  if (paintTraceEnabled()) trace().reset();
  setPaintTraceEnabled(false);
});

/** The same engine with no recorder: every root paints direct. */
const directKit = new Proxy(kit, {
  get: (target, key): unknown => (key === "PictureRecorder" ? undefined : Reflect.get(target, key)),
});

function animate(box: Box, animation: NonNullable<PaintState["animation"]>): Box {
  widgetKernel(box).paint({ animation });
  return box;
}

/** One root mounted twice: cached (the path under test) and forced direct,
 *  both on the same clock. */
function harness(width: number, height: number, build: () => { root: Box }) {
  const clock = { time: 0 };
  const mount = (engine: typeof kit) => {
    const surface = requireFixture(
      kit.MakeSurface(width, height),
      "skia-display-list-animating.test.ts:61: expected kit.MakeSurface(width, height)",
    );
    const text = new SkiaText(kit, { ui: face, mono: face });
    const renderer = new SkiaWidgetRenderer();
    const built = build();
    const target = {
      kit: engine,
      surface,
      text,
      scale: 1,
      palette: themePalette("light"),
      reducedMotion: false,
      clock: { now: () => clock.time },
      environment: {
        typography: { family: "ui" as const, size: 14 },
        metrics: {
          viewportWidth: width,
          viewportHeight: height,
          containingWidth: width,
          containingHeight: height,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    };
    const mounted = built.root.mount(renderer, target);
    const tree = renderer.tree(built.root.id);
    const walks = { full: 0, culled: 0 };
    const paint = tree.painter.paint.bind(tree.painter);
    tree.painter.paint = (...args) => {
      if (args[5]) walks.culled++;
      else walks.full++;
      paint(...args);
    };
    const draw = () => {
      mounted.flush();
      tree.flush();
      renderer.draw(tree);
      return requireFixture(
        surface.getCanvas().readPixels(0, 0, {
          width: surface.width(),
          height: surface.height(),
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-display-list-animating.test.ts:99: expected surface.getCanvas().readPixels(0, 0, { width: surface.width(), height: surface.height(), colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.",
      );
    };
    const dispose = () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    };
    return { ...built, target, tree, walks, draw, dispose, text };
  };
  const cached = mount(kit);
  const direct = mount(directKit);
  /** Draw both at the current time; the cached paint's trace outcome. */
  const frame = () => {
    setPaintTraceEnabled(true);
    trace().reset();
    const ours = cached.draw();
    const paints = requireFixture(
      trace().frames().at(-1),
      "skia-display-list-animating.test.ts:121: expected trace().frames().at(-1)",
    ).paints;
    setPaintTraceEnabled(false);
    const theirs = direct.draw();
    return {
      ours,
      theirs,
      paint: requireFixture(
        paints.find((p) => p.root === cached.root.id),
        "skia-display-list-animating.test.ts:124: expected paints.find((p) => p.root === cached.root.id)",
      ),
    };
  };
  return {
    clock,
    cached,
    direct,
    frame,
    dispose: () => {
      cached.dispose();
      direct.dispose();
    },
  };
}

/** Bytes that differ, and the largest difference. */
function difference(a: Uint8Array, b: Uint8Array): { bytes: number; max: number } {
  let bytes = 0,
    max = 0;
  for (let i = 0; i < a.length; i++) {
    const delta = Math.abs(a[i] - b[i]);
    if (delta) bytes++;
    max = Math.max(max, delta);
  }
  return { bytes, max };
}

const SAME = { bytes: 0, max: 0 };

test("one animating spinner repaints only its extent; the rest of the root is reused", () => {
  const h = harness(200, 80, () => {
    const spinner = animate(
      new Box()
        .w(16)
        .h(6)
        .background(Color.rgb(200, 30, 30)),
      {
        kind: "spin",
        axis: "z",
        durationMs: 1000,
      },
    );
    const root = new Box()
      .flow("column")
      .w(200)
      .h(80)
      .gap(6)
      .p(10)
      .background(Color.rgb(250, 250, 245))
      .child(new Text("Caption that stays put"))
      .child(spinner);
    return { root };
  });
  try {
    const first = h.frame();
    expect(first.paint.outcome).toBe("recorded");
    expect(difference(first.ours, first.theirs)).toEqual(SAME);
    h.cached.walks.full = h.cached.walks.culled = 0;

    h.clock.time = 125; // an eighth of a turn
    const turned = h.frame();
    expect(turned.paint.outcome).toBe("reused");
    expect(turned.paint.detail).toBe("animating extents: 1");
    // The root's walk covered only the spinner's extent.
    expect(h.cached.walks).toEqual({ full: 0, culled: 1 });
    expect(difference(turned.ours, first.ours).bytes).toBeGreaterThan(0);
    expect(difference(turned.ours, turned.theirs)).toEqual(SAME);

    h.clock.time = 375;
    const later = h.frame();
    expect(later.paint.outcome).toBe("reused");
    expect(h.cached.walks).toEqual({ full: 0, culled: 2 });
    expect(difference(later.ours, turned.ours).bytes).toBeGreaterThan(0);
    expect(difference(later.ours, later.theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});

test("an animating node overlapped by a later sibling keeps correct z-order", () => {
  const h = harness(160, 90, () => {
    const dot = new Box()
      .absolute()
      .move(20, 20, 12, 12)
      .background(Color.rgb(230, 120, 0))
      .attentionPulse(1400);
    const cover = new Box()
      .absolute()
      .move(26, 24, 40, 30)
      .background(Color.rgb(20, 60, 200))
      .opacity(0.6);
    const root = new Box()
      .w(160)
      .h(90)
      .background(Color.rgb(240, 240, 240))
      .child(new Text("Behind"))
      .child(dot)
      .child(cover);
    return { root };
  });
  try {
    expect(h.frame().paint.outcome).toBe("recorded");
    for (const time of [350, 700, 1050]) {
      h.clock.time = time;
      const { ours, theirs, paint } = h.frame();
      expect(paint.outcome).toBe("reused");
      expect(paint.detail).toBe("animating extents: 1");
      expect(difference(ours, theirs)).toEqual(SAME);
    }
  } finally {
    h.dispose();
  }
});

// A control transition ends on the clock, with no input change: the culled
// paints must settle it, or the painter would animate (and the desktop draw)
// forever, and the list must re-record so the transition's start frame it
// holds is not shown again.
test("a transition that ends on the clock stops animating and re-records once", () => {
  const bars: Progress[] = [];
  const h = harness(200, 60, () => {
    const bar = new Progress(20, 100).w(120).h(14);
    bars.push(bar);
    const root = new Box()
      .flow("column")
      .w(200)
      .h(60)
      .p(8)
      .gap(6)
      .background(Color.rgb(250, 250, 250))
      .child(new Text("Copying"))
      .child(bar);
    return { root };
  });
  try {
    h.frame();
    h.frame();
    for (const bar of bars) bar.value(80);
    let next = h.frame();
    expect(next.paint.outcome).toBe("recorded");
    expect(h.cached.tree.painter.animating).toBe(true);
    h.clock.time = 100; // halfway through the 200ms transition
    next = h.frame();
    expect(next.paint).toMatchObject({ outcome: "reused", detail: "animating extents: 1" });
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
    h.clock.time = 250; // past its end: this culled paint settles it
    next = h.frame();
    expect(next.paint.outcome).toBe("reused");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
    expect(h.cached.tree.painter.animating).toBe(false);
    h.clock.time = 300;
    next = h.frame();
    expect(next.paint).toMatchObject({ outcome: "recorded", detail: "changed: animating nodes" });
    expect(difference(next.ours, next.theirs).max).toBeLessThanOrEqual(1);
    next = h.frame();
    expect(next.paint.outcome).toBe("reused");
    expect(next.paint.detail).toBeUndefined();
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});

test("unbounded animating extent falls back to direct with a reason", () => {
  // Built twice (cached, then direct): the trace names the cached tree's.
  const inners: Box[] = [];
  const h = harness(160, 90, () => {
    const inner = animate(
      new Box()
        .w(10)
        .h(10)
        .background(Color.rgb(0, 120, 0)),
      {
        kind: "spin",
        axis: "z",
        durationMs: 1000,
      },
    );
    // A spin inside a pulse: the nested animation cannot be bounded.
    inners.push(inner);
    const outer = new Box().w(30).h(30).p(10).attentionPulse(1400).child(inner);
    const root = new Box()
      .w(160)
      .h(90)
      .background(Color.rgb(240, 240, 240))
      .child(outer);
    return { root };
  });
  try {
    h.frame();
    h.clock.time = 200;
    const { ours, theirs, paint } = h.frame();
    expect(paint.outcome).toBe("direct:painter-animating");
    // The pulse holds the spin, so neither can be bounded; the first named wins.
    expect(paint.detail).toMatch(/unbounded extent #\d+ box/);
    expect(difference(ours, theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});

test("animating extents over half the root fall back to direct with a reason", () => {
  const h = harness(100, 40, () => {
    const big = new Box()
      .w(90)
      .h(36)
      .background(Color.rgb(0, 0, 200))
      .attentionPulse(1400);
    return { root: new Box().w(100).h(40).child(big) };
  });
  try {
    h.frame();
    h.clock.time = 300;
    const { ours, theirs, paint } = h.frame();
    expect(paint.outcome).toBe("direct:painter-animating");
    expect(paint.detail).toMatch(/extents cover \d+% of the root/);
    expect(difference(ours, theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});

test("theme/scale/font change repaints cached display-list roots", async () => {
  const h = harness(200, 80, () => {
    const dot = new Box().w(8).h(8).background(Color.accent).attentionPulse(1400);
    const root = new Box()
      .flow("column")
      .w(200)
      .h(80)
      .p(8)
      .gap(4)
      .child(new Text("Themed caption"))
      .child(dot);
    return { root };
  });
  const both = (change: (side: typeof h.cached) => void | Promise<void>) =>
    Promise.all([change(h.cached), change(h.direct)]);
  try {
    expect(h.frame().paint.outcome).toBe("recorded");
    h.clock.time = 100;
    expect(h.frame().paint.outcome).toBe("reused");

    await both((side) => {
      side.target.palette = themePalette("dark");
    });
    h.clock.time = 200;
    let next = h.frame();
    expect(next.paint.outcome).toBe("recorded");
    expect(next.paint.detail).toContain("palette");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
    h.clock.time = 300;
    next = h.frame();
    expect(next.paint.outcome).toBe("reused");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);

    await both((side) => {
      side.target.scale = 2;
    });
    next = h.frame();
    expect(next.paint.outcome).toBe("recorded");
    expect(next.paint.detail).toContain("scale");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
    h.clock.time = 400;
    next = h.frame();
    expect(next.paint.outcome).toBe("reused");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);

    await both((side) => side.text.replaceFontStacks({}));
    next = h.frame();
    expect(next.paint.outcome).toBe("recorded");
    expect(next.paint.detail).toContain("fonts");
    // A record replays its picture, which may fold a group opacity (the
    // pulse's) into its one draw and round a channel by one: the tolerance
    // yore.skia.damageVerify allows. Frames drawn around the pulse are exact.
    expect(difference(next.ours, next.theirs).max).toBeLessThanOrEqual(1);
    // Both frames after it are drawn around the pulse, exactly; the second
    // at the same instant checks the list is still the one just recorded.
    h.clock.time = 500;
    for (let frame = 0; frame < 2; frame++) {
      next = h.frame();
      expect(next.paint).toMatchObject({ outcome: "reused", detail: "animating extents: 1" });
      expect(difference(next.ours, next.theirs)).toEqual(SAME);
    }
  } finally {
    h.dispose();
  }
});

// A widget motion (a tray icon's traffic flash: `#539 box [brightness]`) used
// to send the whole taskbar direct for every frame of the flash. A motion of
// paint-only properties (opacity, brightness, colours) keeps the list and
// repaints only the moving node's extent, as a painter animation does.

/** A taskbar-shaped row: captions, and a small tray icon box to flash. */
function trayRow(build: (icon: Box) => void) {
  return () => {
    const icon = new Box()
      .w(16)
      .h(16)
      .background(Color.rgb(40, 90, 160))
      .brightness(1);
    build(icon);
    const root = new Box()
      .flow("row")
      .w(300)
      .h(40)
      .p(8)
      .gap(8)
      .items("center")
      .background(Color.rgb(236, 236, 242))
      .child(new Text("Start"))
      .child(new Text("Mail — Inbox"))
      .child(icon);
    return { root, icon };
  };
}

test("a paint-only widget motion repaints only the moving node's extent", () => {
  const icons: Box[] = [];
  const h = harness(
    300,
    40,
    trayRow((icon) => icons.push(icon)),
  );
  try {
    h.frame();
    h.frame();
    // The flash: brightness up over 220 ms, as the tray's pulse does.
    for (const icon of icons) icon.motion(["brightness"], 220, "linear").brightness(1.6);
    let next = h.frame();
    expect(h.cached.tree.widgetMotion.active).toBe(true);
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
    const outcomes: string[] = [];
    for (const time of [40, 80, 120, 160, 200]) {
      h.clock.time = time;
      h.cached.walks.full = h.cached.walks.culled = 0;
      next = h.frame();
      outcomes.push(`${next.paint.outcome}${next.paint.detail ? ` (${next.paint.detail})` : ""}`);
      // Kept: the list is drawn around the icon, which alone repaints.
      expect(h.cached.tree.blitPlanKind()).toBe("around");
      expect(h.cached.walks).toEqual({ full: 0, culled: 1 });
      expect(difference(next.ours, next.theirs)).toEqual(SAME);
    }
    expect(outcomes).toEqual(Array.from({ length: 5 }, () => "reused (animating extents: 1)"));
    // Past its end: the motion stops, and the list records the end state once.
    h.clock.time = 260;
    next = h.frame();
    expect(h.cached.tree.widgetMotion.active).toBe(false);
    expect(difference(next.ours, next.theirs).max).toBeLessThanOrEqual(1);
    h.clock.time = 300;
    next = h.frame();
    next = h.frame();
    expect(next.paint.outcome).toBe("reused");
    expect(next.paint.detail).toBeUndefined();
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});

test("a widget motion of a layout or transform property still paints the list direct", () => {
  for (const [property, change] of [
    ["width", (icon: Box) => icon.motion(["width"], 220, "linear").w(40)],
    ["transform", (icon: Box) => icon.motion(["transform"], 220, "linear").translate(6, 0)],
  ] as const) {
    const icons: Box[] = [];
    const h = harness(
      300,
      40,
      trayRow((icon) => icons.push(icon)),
    );
    try {
      h.frame();
      h.frame();
      for (const icon of icons) change(icon);
      h.frame();
      h.clock.time = 80;
      const next = h.frame();
      expect({ property, outcome: next.paint.outcome }).toEqual({
        property,
        outcome: "direct:motion",
      });
      expect(difference(next.ours, next.theirs)).toEqual(SAME);
    } finally {
      h.dispose();
    }
  }
});

// The taskbar's hover sweep: a layout motion (a button's width) ends while a
// paint-only fade on the same root still runs. Keeping the list then
// re-recorded it for the new layout, a record thrown away when the fade
// ended (+0.4 ms on the sweep's p95). It paints direct until every motion
// ends, then records once.
test("a layout motion that ends mid-fade paints direct and records once at the fade's end", () => {
  const rows: { grow: Box; fade: Box }[] = [];
  const h = harness(300, 40, () => {
    const grow = new Box()
      .w(16)
      .h(16)
      .background(Color.rgb(40, 90, 160));
    const fade = new Box()
      .w(16)
      .h(16)
      .background(Color.rgb(160, 90, 40))
      .brightness(1);
    rows.push({ grow, fade });
    const root = new Box()
      .flow("row")
      .w(300)
      .h(40)
      .p(8)
      .gap(8)
      .items("center")
      .background(Color.rgb(236, 236, 242))
      .child(new Text("Start"))
      .child(grow)
      .child(fade);
    return { root };
  });
  try {
    h.frame();
    h.frame();
    for (const { grow, fade } of rows) {
      grow.motion(["width"], 100, "linear").w(24);
      fade.motion(["brightness"], 300, "linear").brightness(1.6);
    }
    const outcomes: string[] = [];
    for (const time of [0, 40, 80, 120, 160, 200, 240, 280, 340, 380, 420]) {
      h.clock.time = time;
      const next = h.frame();
      outcomes.push(`${String(time)} ${next.paint.outcome}`);
      expect({ time, ...difference(next.ours, next.theirs) }).toEqual({ time, ...SAME });
    }
    // The width settles inside the 120 ms flush; the brightness runs on.
    expect(outcomes.slice(0, 8)).toEqual(
      [0, 40, 80, 120, 160, 200, 240, 280].map((time) => `${String(time)} direct:motion`),
    );
    expect(outcomes.slice(8)).toEqual(["340 recorded", "380 reused", "420 reused"]);
  } finally {
    h.dispose();
  }
});

test("a paint-only widget motion too wide to draw around is refused as motion", () => {
  const boxes: Box[] = [];
  const h = harness(300, 40, () => {
    const wide = new Box()
      .w(280)
      .h(32)
      .background(Color.rgb(40, 90, 160))
      .brightness(1);
    boxes.push(wide);
    const root = new Box()
      .w(300)
      .h(40)
      .p(4)
      .background(Color.rgb(236, 236, 242))
      .child(wide);
    return { root };
  });
  try {
    h.frame();
    h.frame();
    for (const wide of boxes) wide.motion(["brightness"], 220, "linear").brightness(1.6);
    h.frame();
    h.clock.time = 80;
    const next = h.frame();
    expect(next.paint.outcome).toBe("direct:motion");
    expect(next.paint.detail).toContain("extents cover");
    expect(difference(next.ours, next.theirs)).toEqual(SAME);
  } finally {
    h.dispose();
  }
});
