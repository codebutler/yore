import { defined } from "../invariants.ts";
// An opt-in, one-shot design picture for a placed UserControl. Each instance
// owns a worker VM and paints into the Canvas on its own design surface.
// Preview code receives only a Painter and literal data; generated host
// members are refused, so it cannot mutate the desktop while designing.

import { Box, Canvas, Text, dangerColor } from "../../gui/toolkit.ts";
import { canvasPainting } from "../../gui/internal/widgets/canvas.ts";
import type { WrenVM } from "../types.ts";
import { wrapCanvas } from "../generated/gui/pictures/host.ts";
import { wrenLiteral } from "../bindings/dispatch.ts";
import { findClass, outline } from "./code-model.ts";
import type { AnyControlInstance, PropValue } from "./controls/registry.ts";
import type { UserControlUnit } from "./controls/user-control.ts";
import type { ProjectDoc } from "./project-model.ts";

export interface ControlPreview {
  readonly canvas: string;
  readonly data: Readonly<Record<string, string | number | boolean | null>>;
}

export interface ControlPreviewHandle {
  stop(): void;
  update(props: Readonly<Record<string, PropValue>>): void;
  colorScheme(mode: "light" | "dark" | null): void;
}

/** Class attributes are data, parsed without executing any Wren. `#previewCanvas`
 * names a Canvas on the UserControl. Other `#previewX` attributes supply X to
 * its static `designPaint(painter, data)` method. Placement values win. */
export function controlPreview(
  unit: UserControlUnit,
  props: Readonly<Record<string, PropValue>>,
): ControlPreview | null {
  const cls = findClass(outline(unit.doc.code), unit.doc.form.name);
  if (!cls?.members.some((m) => m.name === "designPaint" && m.isStatic && m.params.length === 2))
    return null;
  const canvas = cls.attributes.find((a) => a.name === "previewCanvas")?.value;
  if (!canvas || !unit.doc.controls.some((c) => c.name === canvas && c.type === "Canvas"))
    return null;
  const data: Record<string, string | number | boolean | null> = {};
  for (const attr of cls.attributes) {
    if (!attr.name.startsWith("preview") || attr.name === "previewCanvas" || attr.value === null)
      continue;
    const key = attr.name.slice(7);
    if (!key) continue;
    const name = defined(key[0], "required key[0]").toLowerCase() + key.slice(1);
    try {
      const value: unknown = JSON.parse(attr.value);
      data[name] =
        typeof value === "string" || typeof value === "number" || typeof value === "boolean"
          ? value
          : attr.value;
    } catch {
      data[name] = attr.value;
    }
  }
  return { canvas, data: { ...data, ...props } };
}

/** Attach a preview to the already-built design image. The returned cleanup
 * terminates this instance's VM even if its Wren code is still running. */
export function paintControlPreview(
  project: ProjectDoc,
  unit: UserControlUnit,
  props: Readonly<Record<string, PropValue>>,
  instances: ReadonlyMap<string, AnyControlInstance>,
  image: Box,
  onError: (message: string) => void,
): ControlPreviewHandle {
  const config = controlPreview(unit, {});
  if (!config) return { stop() {}, update() {}, colorScheme() {} };
  const literal = (values: Readonly<Record<string, PropValue>>) =>
    `{${Object.entries({ ...config.data, ...values })
      .map(
        ([key, value]) =>
          `${wrenLiteral(key)}: ${typeof value === "string" ? wrenLiteral(value) : JSON.stringify(value)}`,
      )
      .join(", ")}}`;
  let dataLiteral = literal(props);
  const spec = defined(
    unit.doc.controls.find((c) => c.name === config.canvas),
    "unit.doc.controls.find((c) => c.name === config.canvas) must exist",
  );
  const canvas = instances.get(spec.id)?.widget;
  if (!(canvas instanceof Canvas)) return { stop() {}, update() {}, colorScheme() {} };

  let disposed = false;
  const isDisposed = (): boolean => disposed;
  let vm: WrenVM | null = null;
  let booting = true;
  let canvasRef = "";
  let ready = false;
  let errorText = "";
  let lastError = "";
  let errorPlace = "";
  const sourcePlace = (line: number) => {
    for (const module of project.modules) {
      const count = module.code.split("\n").length;
      if (line <= count) return `${module.name} line ${String(line)}`;
      line -= count;
    }
    return `line ${String(line)}`;
  };
  let postError = "";
  let errorLayer: Box | null = null;
  const showError = (message: string) => {
    if (isDisposed() || errorText) return;
    errorText = message;
    onError(`${unit.doc.form.name} preview: ${message}`);
    errorLayer = new Box()
      .absolute()
      .inset(0)
      .background(dangerColor(0.12))
      .padding(5)
      .tooltip(message)
      .child(new Text("Preview error · see Output").size(11).preWrap());
    image.child(errorLayer);
  };
  const errorMessage = () =>
    `${lastError || postError || "drawing failed"}${errorPlace ? ` (${errorPlace})` : ""}`;
  const fail = (message = errorMessage()) => {
    showError(message);
    terminate();
  };
  const terminate = () => {
    disposed = true;
    const running = vm;
    vm = null;
    if (running) void running.dispose();
  };
  const stop = () => {
    terminate();
    errorLayer?.dispose();
    errorLayer = null;
  };
  void (async () => {
    try {
      const { createVM } = await import("../index.ts");
      if (isDisposed()) return;
      const errors: string[] = [];
      const made = await createVM({
        thread: "worker",
        stdlib: true,
        library: "class UserControl {}\nclass DesignContext { static isDesignMode { true } }",
        hosts: {
          bindings: [],
          // The one generated host operation belongs to trusted bootstrap.
          // Before any user source runs, revoke it too. VM-local values and
          // drawing remain available; no desktop member is ever granted.
          refuseMember: (wire) =>
            booting && wire === "gui/pictures.Canvas.onPaint"
              ? null
              : "is not available in a design preview",
          onBindings: (bindings) => {
            const ref = bindings.ref(wrapCanvas.wrap(canvas));
            canvasRef = `{"__ref": [${ref.__ref.map(wrenLiteral).join(", ")}]}`;
          },
          onEventError: (_id, error) => {
            fail(String(error));
          },
          onBlockSettled: ({ failed, idle }) => {
            if (failed !== null || (idle && postError)) fail();
          },
        },
        onError: (type, module, line, message, post) => {
          errors.push(message);
          if (type !== 2) {
            lastError = message;
            errorPlace = type === 0 && module === "main" ? sourcePlace(line) : "";
          } else if (module === "main" && !errorPlace) errorPlace = sourcePlace(line);
          // A refused post still lets its interpret return 0. It fails the
          // preview just like an uncaught error in the Paint block.
          if (post && type !== 2 && !postError) postError = message;
        },
        watchdog: {
          budgetMs: 350,
          onNotResponding: (control) => {
            control.end();
          },
        },
      });
      if (isDisposed()) {
        void made.dispose();
        return;
      }
      vm = made;
      // Subscribe through the generated proxy before running user code.
      // A first Paint during setup is harmless: the drawing block is not
      // installed until the source compiled and its literal data is ready.
      const boot = await made.interpret(
        `var designPaint_ = null
var designData_ = null
Refs_.get(${canvasRef}).onPaint {|e|
  if (designPaint_ != null) designPaint_.call(e.painter, designData_.call())
}`,
        { library: true },
      );
      booting = false;
      if (isDisposed()) return;
      if (boot !== 0 || postError) {
        fail();
        return;
      }
      // Modules may hold the same drawing helper the live UserControl uses.
      // No form, window, control event, or Load method is executed here.
      const source = [...project.modules.map((m) => m.code), unit.doc.code].join("\n");
      if ((await made.interpret(source)) !== 0 || postError) {
        fail(lastError ? errorMessage() : (errors[0] ?? "Wren could not compile"));
        return;
      }
      if (isDisposed()) return;
      // Each Paint gets a fresh literal map, as the old one-shot call did.
      let installed: string;
      do {
        installed = dataLiteral;
        const setup = await made.interpret(
          `designData_ = Fn.new { ${installed} }
designPaint_ = Fn.new {|p, data| ${unit.doc.form.name}.designPaint(p, data) }`,
          { library: true },
        );
        if (isDisposed()) return;
        if (setup !== 0 || postError) {
          fail();
          return;
        }
        // A property can change while the worker is compiling this glue.
      } while (installed !== dataLiteral);
      ready = true;
      // The VM may finish after this Canvas mounted and received its first
      // resize. Give CanvasPainting that measured size to claim its surface.
      if (canvas.lifecycle === "mounted") {
        const size = canvas.measureLayout();
        canvasPainting(canvas).resized(size.width, size.height);
      }
      canvas.refresh();
    } catch (error) {
      showError(String(error));
      terminate();
    }
  })();
  return {
    stop,
    colorScheme(mode) {
      canvasPainting(canvas).previewColorScheme(mode);
    },
    update(next) {
      const value = literal(next);
      if (value === dataLiteral) return;
      dataLiteral = value;
      if (vm && ready && !isDisposed())
        void vm
          .interpret(`designData_ = Fn.new { ${value} }`, { library: true })
          .then((rc) => {
            if (isDisposed()) return;
            if (rc !== 0 || postError) fail();
            else canvas.refresh();
          })
          .catch((error: unknown) => {
            fail(String(error));
          });
    },
  };
}
