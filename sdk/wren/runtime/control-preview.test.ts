import { required as strictFixture } from "../../std/testing/required.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import { controlPreview } from "./control-preview.ts";
import { startTestRun } from "./test-run.ts";

const HOURS = "yore.time.hours";
let kept: Map<string, string>;
let releaseStorage = () => {};
beforeEach(() => {
  kept = new Map([[HOURS, "24"]]);
  releaseStorage = bindTestStorage(kept);
});
afterEach(() => {
  releaseStorage();
});

const clock = () =>
  parseProject(readFileSync(new URL("../../../apps/clock/clock.wap", import.meta.url), "utf8"));

test("Clock's design picture gets literal, deterministic data from its UserControl", () => {
  const project = clock();
  const unit = project.userControls[0];
  expect(controlPreview(unit, {}, BUILTIN_CONTROLS)).toEqual({
    canvas: "face",
    data: { hour: 10, minute: 8, second: 30 },
  });
  expect(controlPreview(unit, { hour: 4 }, BUILTIN_CONTROLS)?.data.hour).toBe(4);
});

test("Clock's live analog UserControl paints and owns its own timer", async () => {
  const run = await startTestRun(clock());
  try {
    expect(run.timers()).toHaveLength(2); // digital/calendar and analog face
    const commands = await run.paint("c_face/c_analog_face");
    expect(commands).toHaveLength(18);
  } finally {
    await run.vm.dispose();
  }
});

// Exercise the production worker preview and generated event encoder. The
// canvas owns a command-stream surface, so no DOM or GPU is needed.
import { Box, Canvas } from "../../gui/toolkit.ts";
import type { CanvasPaintEvent } from "../../gui/internal/widgets/canvas.ts";
import type { DrawingThread } from "../../platform/drawing/thread.ts";
import { makePainter } from "../../gui/internal/painters.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import { until, tick } from "../test-vm.ts";
import { BUILTIN_CONTROLS, ControlRegistry, builtinControlType } from "./controls/registry.ts";
import { paintControlPreview } from "./control-preview.ts";
import type { PropValue } from "./controls/types.ts";

class PreviewCanvas extends Canvas {
  pictures: unknown[] = [];
  handler?: (e: CanvasPaintEvent) => void;
  rejectSubscription = false;
  frame = 0;
  surface = 0;
  override onPaint(fn: (e: CanvasPaintEvent) => void, thread?: DrawingThread): this {
    if (this.rejectSubscription) throw new Error("subscription failed");
    this.handler = fn;
    this.surface = strictFixture(thread, "expected thread").attach(
      { type: "drawing-command-stream", displayPaced: true },
      { width: 240, height: 160, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      { picture: (p) => this.pictures.push(p), committed() {}, idle() {} },
    );
    return this;
  }
  override refresh(): this {
    this.handler?.({ painter: makePainter(this.surface, ++this.frame, 240, 160, 1) });
    return this;
  }
}

function preview(
  body: string,
  top = "",
  mayRun = true,
  props: Readonly<Record<string, PropValue>> = {},
) {
  const project = clock();
  const original = strictFixture(project.userControls[0], "expected project.userControls[0]");
  const unit = {
    ...original,
    doc: {
      ...original.doc,
      code: `${top}
import "gui/drawing" for Paint
import "std/color" for Color
#previewCanvas=face
class ${original.doc.form.name} is UserControl {
  static designPaint(p, data) {
    ${body}
  }
}
`,
    },
  };
  const canvas = new PreviewCanvas();
  const image = new Box().child(canvas);
  const errors: string[] = [];
  const id = strictFixture(
    unit.doc.controls.find((c) => c.name === "face"),
    'expected unit.doc.controls.find((c) => c.name === "face")',
  ).id;
  const handle = paintControlPreview(
    project,
    unit,
    { hour: 10, ...props },
    new Map([
      [
        id,
        strictFixture(builtinControlType("Canvas"), 'expected builtinControlType("Canvas")').adopt(
          canvas,
        ),
      ],
    ]),
    image,
    (e) => errors.push(e),
    BUILTIN_CONTROLS,
    () => Promise.resolve(mayRun),
  );
  return {
    canvas,
    image,
    errors,
    handle,
    stop() {
      handle.stop();
      image.dispose();
    },
  };
}

test("code that may not run paints nothing and is no error", async () => {
  const p = preview("p.drawRect(0, 0, p.width, p.height, Paint.new().color(Color.red))", "", false);
  try {
    await tick();
    p.canvas.refresh();
    p.handle.update({ hour: 4 });
    await tick();
    expect([p.canvas.pictures, p.errors]).toEqual([[], []]);
    expect(p.image.childNodes).toHaveLength(1);
  } finally {
    p.stop();
  }
});

test("the preview repaints literal property data through the worker and stops on disposal", async () => {
  const p = preview('p.drawRect(data["hour"], 0, p.width, p.height, Paint.new().color(Color.red))');
  try {
    await until(() => p.canvas.pictures.length > 0 || p.errors.length > 0, "preview frame");
    expect(p.errors).toEqual([]);
    const first = JSON.stringify(p.canvas.pictures.at(-1));
    p.handle.update({ hour: 4 });
    await until(() => p.canvas.pictures.length >= 2 || p.errors.length > 0, "updated frame");
    expect(p.errors).toEqual([]);
    expect(JSON.stringify(p.canvas.pictures.at(-1))).not.toBe(first);
    p.handle.stop();
    const count = p.canvas.pictures.length;
    p.canvas.refresh();
    p.handle.update({ hour: 6 });
    await tick();
    expect(p.canvas.pictures).toHaveLength(count);
  } finally {
    p.stop();
  }
});

test("a designPaint error overlays once and names its user line", async () => {
  const p = preview('Fiber.abort("preview boom")');
  try {
    await until(() => p.errors.length > 0, "preview error");
    expect(p.errors[0]).toMatch(/preview boom.*line 7/);
    expect(p.image.childNodes).toHaveLength(2);
    p.canvas.refresh();
    await tick();
    expect(p.errors).toHaveLength(1);
    p.handle.stop();
    expect(p.image.childNodes).toHaveLength(1);
  } finally {
    p.stop();
  }
});

for (const [label, imports, action] of [
  ["windows", 'import "gui/toolkit" for Window', "Window.new()"],
  ["controls", 'import "gui/pictures" for Canvas', "Canvas.new()"],
  ["timers", 'import "std/timers" for Timers', "Timers.every(1) {}"],
  [
    "files",
    'import "system/files" for Files',
    'Files.writeText("/Home/preview-escape.txt", "bad")',
  ],
  ["network", 'import "net/http" for Http', 'Http.fetch("https://example.invalid")'],
  ["designer setters", "", 'Refs_.get({"__ref": ["Canvas", "h1"]}).animate(true)'],
  ["extra paint subscriptions", "", 'Refs_.get({"__ref": ["Canvas", "h1"]}).onPaint {}'],
] as const) {
  test(`preview refuses ${label} in user code`, async () => {
    const p = preview(action, imports);
    try {
      await until(() => p.errors.length > 0, `refused ${label}`);
      expect(p.errors[0]).toMatch(/not available|Unknown host method/);
      expect(p.canvas.getAnimate()).toBe(false);
    } finally {
      p.stop();
    }
  });
}

test("a preview reads the hours the user chose, and keeps its own choice to itself", async () => {
  const p = preview(
    'if (TimeFormat.usesTwelveHours() != data["twelve"]) Fiber.abort("other hours")\np.clear()',
    'import "system/time-format" for TimeFormat\nif (TimeFormat.hourChoice() != "24") Fiber.abort("not the user\'s")\nTimeFormat.setHourChoice("12")',
    true,
    { twelve: true },
  );
  try {
    await until(() => p.canvas.pictures.length > 0 || p.errors.length > 0, "preview frame");
    expect(p.errors).toEqual([]);
    expect(kept.get(HOURS)).toBe("24");
  } finally {
    p.stop();
  }
});

test("a runaway designPaint is stopped by the worker watchdog", async () => {
  const p = preview("while (true) {}");
  try {
    await until(() => p.errors.length > 0, "preview watchdog", 5000);
    expect(p.errors[0]).toMatch(/watchdog|not responding/i);
  } finally {
    p.stop();
  }
}, 10000);

test("the bootstrap allowance is revoked before a module's top-level source runs", async () => {
  const p = preview("", 'Refs_.get({"__ref": ["Canvas", "h1"]}).onPaint {}');
  try {
    await until(() => p.errors.length > 0, "refused module subscription");
    expect(p.errors[0]).toContain("Canvas.onPaint is not available in a design preview");
    expect(p.canvas.pictures).toHaveLength(0);
  } finally {
    p.stop();
  }
});

test("a property changed before the worker is ready supplies the first frame", async () => {
  const p = preview('if (data["hour"] != 4) Fiber.abort("stale property")\np.clear()');
  try {
    p.handle.update({ hour: 4 });
    await until(() => p.canvas.pictures.length > 0 || p.errors.length > 0, "first updated frame");
    expect(p.errors).toEqual([]);
  } finally {
    p.stop();
  }
});

test("stopping before the worker is ready never subscribes or reports errors", async () => {
  const p = preview('Fiber.abort("should not run")');
  p.stop();
  await tick();
  expect(p.canvas.handler).toBeUndefined();
  expect(p.errors).toEqual([]);
});

test("each repaint receives fresh literal data, even if designPaint mutated its map", async () => {
  const p = preview(
    'if (data["hour"] != 10) Fiber.abort("mutated data leaked")\ndata["hour"] = 99\np.clear()',
  );
  try {
    await until(() => p.canvas.pictures.length > 0 || p.errors.length > 0, "first literal frame");
    expect(p.errors).toEqual([]);
    p.canvas.refresh();
    await until(() => p.canvas.pictures.length > 1 || p.errors.length > 0, "fresh literal frame");
    expect(p.errors).toEqual([]);
  } finally {
    p.stop();
  }
});

test("a generated subscription post failure reaches the preview overlay", async () => {
  const p = preview("p.clear()");
  p.canvas.rejectSubscription = true;
  try {
    await until(() => p.errors.length > 0, "failed Paint subscription");
    expect(p.errors[0]).toContain("subscription failed");
    expect(p.image.childNodes).toHaveLength(2);
    expect(p.canvas.pictures).toHaveLength(0);
  } finally {
    p.stop();
  }
});

test("a UserControl must opt in with both a Paint method and an existing Canvas", () => {
  const unit = strictFixture(clock().userControls[0], "expected clock().userControls[0]");
  expect(
    controlPreview(
      {
        ...unit,
        doc: {
          ...unit.doc,
          code: unit.doc.code.replace("static designPaint", "static otherPaint"),
        },
      },
      {},
      BUILTIN_CONTROLS,
    ),
  ).toBeNull();
  expect(
    controlPreview({ ...unit, doc: { ...unit.doc, controls: [] } }, {}, BUILTIN_CONTROLS),
  ).toBeNull();
  expect(
    controlPreview(
      { ...unit, doc: { ...unit.doc, code: unit.doc.code.replace('#previewCanvas = "face"', "") } },
      {},
      BUILTIN_CONTROLS,
    ),
  ).toBeNull();
});

test("multiple failed posts report a message and line from the same failure", async () => {
  const p = preview(
    'Refs_.get({"__ref": ["Canvas", "h1"]}).animate(true)\nRefs_.get({"__ref": ["Canvas", "h1"]}).opaque(true)',
  );
  try {
    await until(() => p.errors.length > 0, "failed posts");
    expect(p.errors[0]).toMatch(/Canvas\.opaque.*line 8/);
  } finally {
    p.stop();
  }
});

// The preview reads the paint surface its control's class declares
// (`@wren-paint-surface`), never the name Canvas: a canvas under another name
// that declares one is previewed the same; without the declaration it is not.
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { widgetControlType } from "./controls/widget-control.ts";

test("a control under another name that declares a paint surface is previewed like a Canvas", async () => {
  class Sketch extends PreviewCanvas {}
  const declared = {
    ...strictFixture(
      DESIGNER_CONTROLS.find((d) => d.widget === "Canvas"),
      'control-preview.test.ts:297: expected DESIGNER_CONTROLS.find((d) => d.widget === "Canvas")',
    ),
    widget: "Sketch",
  };
  const desc = BUILTIN_CONTROLS.type("Canvas").desc;
  const { paintSurface: _, ...plain } = declared;
  const project = clock();
  const original = project.userControls[0];
  const unit = {
    ...original,
    doc: {
      ...original.doc,
      controls: original.doc.controls.map((c) =>
        c.name === "face" ? { ...c, type: "Sketch" } : c,
      ),
      code: `import "gui/drawing" for Paint
import "std/color" for Color
#previewCanvas=face
class ${original.doc.form.name} is UserControl {
  static designPaint(p, data) {
    p.drawRect(data["hour"], 0, p.width, p.height, Paint.new().color(Color.red))
  }
}
`,
    },
  };
  const id = strictFixture(
    unit.doc.controls.find((c) => c.name === "face"),
    'control-preview.test.ts:320: expected unit.doc.controls.find((c) => c.name === "face")',
  ).id;
  // Declared: found, subscribed and painted.
  const types = new ControlRegistry([widgetControlType(declared, Sketch, desc)]);
  expect(controlPreview(unit, {}, types)?.canvas).toBe("face");
  const canvas = new Sketch();
  const image = new Box().child(canvas);
  const errors: string[] = [];
  const handle = paintControlPreview(
    project,
    unit,
    { hour: 10 },
    new Map([[id, types.type("Sketch").adopt(canvas)]]),
    image,
    (e) => errors.push(e),
    types,
    () => Promise.resolve(true),
  );
  try {
    await until(() => canvas.pictures.length > 0 || errors.length > 0, "preview frame");
    expect(errors).toEqual([]);
  } finally {
    handle.stop();
    image.dispose();
  }
  // Not declared: no preview, nothing subscribed.
  const without = new ControlRegistry([widgetControlType(plain, Sketch, desc)]);
  expect(controlPreview(unit, {}, without)).toBeNull();
  const other = new Sketch();
  const otherImage = new Box().child(other);
  const none = paintControlPreview(
    project,
    unit,
    { hour: 10 },
    new Map([[id, without.type("Sketch").adopt(other)]]),
    otherImage,
    () => {},
    without,
    () => Promise.resolve(true),
  );
  await tick();
  expect(other.handler).toBeUndefined();
  none.stop();
  otherImage.dispose();
});
