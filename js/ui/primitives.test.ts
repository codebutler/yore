import { test, expect } from "bun:test";
import {
  Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range,
  NativeSelect, FileInput,
} from "./primitives.ts";
import { jsx } from "./jsx-runtime.ts";

// Spec-output tests: each primitive returns INERT spec data ({_pcui:"el",...}),
// never a DOM node. DOM-only behavior (focus, typing, drag) is verified in
// Playwright. These assert tag, attr pass-through, style, event projection.

test("every primitive returns an inert _pcui:'el' spec (never a DOM node)", () => {
  for (const spec of [
    Box(), Text(), Image(), Canvas(), Input(), TextArea(), Checkbox(),
    Radio(), Range(), NativeSelect({ options: [] }), FileInput(),
  ]) {
    expect(spec._pcui).toBe("el");
    expect(typeof spec.kind).toBe("string");
  }
});

test("Box → div, full event surface projects to lowercase keys + controllerRef", () => {
  const onClick = () => {};
  const onPointerDown = () => {};
  const onDragStart = () => {};
  let ctrl: unknown;
  const spec = Box({
    style: { padding: "4px" },
    class: "panel",
    onClick,
    onPointerDown,
    onDragStart,
    controllerRef: (c) => { ctrl = c; },
  });
  expect(spec.kind).toBe("div");
  expect(spec.style).toMatchObject({ padding: "4px" });
  expect(spec.class).toBe("panel");
  expect(spec.on?.click).toBe(onClick);
  expect(spec.on?.pointerdown).toBe(onPointerDown);
  expect(spec.on?.dragstart).toBe(onDragStart);
  expect(typeof spec.controllerRef).toBe("function");
  expect(ctrl).toBeUndefined(); // controllerRef is only invoked at realize, not build
});

test("Box scrollbar variant + tabIndex/draggable land in attrs", () => {
  const spec = Box({ scrollbar: "slim", tabIndex: 0, draggable: true });
  expect(spec.attrs).toMatchObject({ scrollbar: "slim", tabIndex: 0, draggable: true });
});

test("Box forwards data-*/aria-* props into attrs (direct call)", () => {
  const spec = Box({ "data-foo": "x", "aria-label": "y" });
  expect(spec.attrs).toMatchObject({ "data-foo": "x", "aria-label": "y" });
});

test("Box drops a data-* prop whose value is undefined (conditional hook)", () => {
  const active = false;
  const spec = Box({ "data-active": active ? "" : undefined });
  expect(spec.attrs?.["data-active"]).toBeUndefined();
});

test("<Box data-foo aria-label> (JSX path) lands data-*/aria-* in attrs", () => {
  // `<Box data-foo="x" aria-label="y" />` compiles to this jsx() call; asserting
  // through the runtime keeps this a plain .ts test while exercising the JSX path.
  const result = jsx(Box, { "data-foo": "x", "aria-label": "y" });
  // jsx() returns WidgetTree; when called with a widget function it returns ElementSpec.
  // Narrow via the discriminant (_pcui:"el") rather than casting to an ad-hoc type.
  if (typeof result !== "object" || result === null || Array.isArray(result) || !("_pcui" in result)) {
    throw new Error("expected ElementSpec from jsx(Box, ...)");
  }
  const spec = result; // narrowed to ElementSpec by the guards above
  expect(spec.attrs).toMatchObject({ "data-foo": "x", "aria-label": "y" });
});

test("Text → span, title passes through", () => {
  const spec = Text({ title: "hi", children: "x" });
  expect(spec.kind).toBe("span");
  expect(spec.attrs).toMatchObject({ title: "hi" });
  expect(spec.children).toBe("x");
});

test("Text forwards data-*/aria-* props into attrs", () => {
  const spec = Text({ "data-label": "x", "aria-hidden": "true" });
  expect(spec.attrs).toMatchObject({ "data-label": "x", "aria-hidden": "true" });
});

test("Image → img with src/alt/width/height", () => {
  const spec = Image({ src: "/a.png", alt: "a", width: 16, height: 16 });
  expect(spec.kind).toBe("img");
  expect(spec.attrs).toMatchObject({ src: "/a.png", alt: "a", width: 16, height: 16 });
});

test("Canvas → canvas; draw callback rides on the typed host channel, pointer events project", () => {
  const draw = () => {};
  const onPointerDown = () => {};
  const spec = Canvas({ width: 100, height: 50, draw, onPointerDown });
  expect(spec.kind).toBe("canvas");
  expect(spec.attrs).toMatchObject({ width: 100, height: 50 });
  // draw is a host-realm callback — on spec.host, NOT the inert attrs bag.
  expect(spec.attrs?.draw).toBeUndefined();
  expect(spec.host?.draw).toBe(draw);
  expect(spec.on?.pointerdown).toBe(onPointerDown);
});

test("Input → input[type=text default], documented props pass through, onChange projects", () => {
  const onChange = () => {};
  const spec = Input({
    value: "hi", placeholder: "name", autofocus: true, readOnly: true,
    disabled: false, inputMode: "numeric", autocomplete: "off", name: "x", onChange,
  });
  expect(spec.kind).toBe("input");
  expect(spec.attrs).toMatchObject({
    type: "text", value: "hi", placeholder: "name", autofocus: true,
    readOnly: true, inputMode: "numeric", autocomplete: "off", name: "x",
  });
  expect(spec.on?.change).toBe(onChange);
});

test("Input honors explicit type", () => {
  expect(Input({ type: "password" }).attrs?.type).toBe("password");
});

test("TextArea → textarea with rows/wrap", () => {
  const spec = TextArea({ rows: 4, wrap: "soft", value: "y" });
  expect(spec.kind).toBe("textarea");
  expect(spec.attrs).toMatchObject({ rows: 4, wrap: "soft", value: "y" });
});

test("Checkbox → input[type=checkbox] with checked/name", () => {
  const onChange = () => {};
  const spec = Checkbox({ checked: true, name: "c", onChange });
  expect(spec.kind).toBe("input");
  expect(spec.attrs).toMatchObject({ type: "checkbox", checked: true, name: "c" });
  expect(spec.on?.change).toBe(onChange);
});

test("Radio → input[type=radio] with value/name grouping", () => {
  const spec = Radio({ checked: false, name: "g", value: "a" });
  expect(spec.attrs).toMatchObject({ type: "radio", name: "g", value: "a" });
});

test("Range → input[type=range] with min/max/step", () => {
  const spec = Range({ value: 5, min: 0, max: 10, step: 1 });
  expect(spec.attrs).toMatchObject({ type: "range", value: 5, min: 0, max: 10, step: 1 });
});

test("Range applies min/max BEFORE value so the browser doesn't clamp it", () => {
  // attrs key order is the apply order the impl iterates; bounds must precede
  // value (a native range clamps value to its current [min,max] when set).
  const spec = Range({ value: 250, min: 200, max: 300, step: 1 });
  expect(spec.attrs).toBeDefined();
  if (!spec.attrs) return; // narrows spec.attrs to Record<string, unknown> for Object.keys
  const keys = Object.keys(spec.attrs);
  expect(keys.indexOf("min")).toBeLessThan(keys.indexOf("value"));
  expect(keys.indexOf("max")).toBeLessThan(keys.indexOf("value"));
  expect(keys.indexOf("step")).toBeLessThan(keys.indexOf("value"));
});

test("NativeSelect → select; options ride the typed host channel", () => {
  const opts = [{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }];
  const spec = NativeSelect({ value: "a", options: opts });
  expect(spec.kind).toBe("select");
  expect(spec.attrs?.value).toBe("a");
  // options is structured host data — on spec.host, NOT the inert attrs bag.
  expect(spec.attrs?.options).toBeUndefined();
  expect(spec.host?.options).toEqual(opts);
});

test("FileInput → hidden input[type=file]; onPick rides the typed host channel", () => {
  const onPick = () => {};
  const spec = FileInput({ accept: "image/*", multiple: true, onPick });
  expect(spec.kind).toBe("input");
  expect(spec.attrs).toMatchObject({ type: "file", accept: "image/*", multiple: true });
  // onPick is a host-realm callback — on spec.host, NOT the inert attrs bag.
  expect(spec.attrs?.onPick).toBeUndefined();
  expect(spec.host?.onPick).toBe(onPick);
});
