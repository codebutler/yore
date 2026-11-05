// An opt-in, one-shot design picture for a placed UserControl. Each instance
// owns a worker VM and paints into the Canvas on its own design surface.
// Preview code receives only a Painter and literal data; generated host
// services are absent, so it cannot mutate the desktop while designing.

import { Box, Canvas, Text, dangerColor } from "../../gui/toolkit.ts";
import { canvasPainting, type CanvasPaintEvent } from "../../gui/internal/widgets/canvas.ts";
import type { WrenVM } from "../types.ts";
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
    const name = key[0]!.toLowerCase() + key.slice(1);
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
  const spec = unit.doc.controls.find((c) => c.name === config.canvas)!;
  const canvas = instances.get(spec.id)?.widget;
  if (!(canvas instanceof Canvas)) return { stop() {}, update() {}, colorScheme() {} };

  let disposed = false;
  let vm: WrenVM | null = null;
  let frameSerial = 0;
  const frames = new Map<number, CanvasPaintEvent["painter"]>();
  let errorText = "";
  let lastError = "";
  let postError = "";
  let errorLayer: Box | null = null;
  const showError = (message: string) => {
    if (disposed || errorText) return;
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
      if (disposed) return;
      const errors: string[] = [];
      const made = await createVM({
        thread: "worker",
        stdlib: true,
        hostAccess: "embedder-only",
        library: "class UserControl {}\nclass DesignContext { static isDesignMode { true } }",
        methods: {
          "wrench.previewFrame": (arg) =>
            JSON.stringify(frames.get(Number(JSON.parse(arg))) ?? null),
        },
        onError: (type, _module, _line, message, post) => {
          errors.push(message);
          if (type !== 2) lastError = message;
          // A post's failure (a refused subscription or setter) is reported
          // here while its interpret still answers 0: it fails the preview
          // all the same.
          if (post && type !== 2 && !postError) postError = message;
        },
        watchdog: {
          budgetMs: 350,
          onNotResponding: (control) => control.end(),
        },
      });
      if (disposed) {
        void made.dispose();
        return;
      }
      vm = made;
      // Modules may hold the same drawing helper the live UserControl uses.
      // No form, window, control event, or Load method is executed here.
      const source = [...project.modules.map((m) => m.code), unit.doc.code].join("\n");
      if ((await made.interpret(source)) !== 0 || postError) {
        showError(postError || (errors[0] ?? "Wren could not compile"));
        terminate();
        return;
      }
      if (disposed) return;
      canvas.onPaint((event) => {
        if (disposed || !vm) return;
        const id = ++frameSerial;
        frames.set(id, event.painter);
        void vm
          .interpret(
            `import "gui/drawing" for Painter\n${unit.doc.form.name}.designPaint(Painter.fromMap_(Host.callJSON("wrench.previewFrame", ${id})), ${dataLiteral})`,
            { library: true },
          )
          .then((rc) => {
            if (rc !== 0 || postError) {
              showError(postError || lastError || "drawing failed");
              terminate();
            }
          })
          .catch((error) => {
            showError(String(error));
            terminate();
          })
          .finally(() => {
            frames.delete(id);
          });
      }, made.drawing);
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
      if (vm && !disposed) canvas.refresh();
    },
  };
}
