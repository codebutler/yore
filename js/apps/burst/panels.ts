// Burst — right-rail panels: Properties (fill / stroke / live effects /
// styles of the current selection) and Layers (a per-layer stack of objects).
// DOM-free toolkit widgets (shell-migration epic #420, issue #554 PR-B1) —
// `createPanelsView(cb)` returns a widget tree (`root`) plus two imperative
// setters (`renderProps`/`renderLayers`) that push a fresh snapshot into a
// signal; `bindWidget` rebuilds the affected sub-tree, mirroring the classic
// file's full-teardown-per-render behavior (`propsEl.replaceChildren()`) but
// through the toolkit's reactive primitive instead of raw DOM churn. The
// driver (`burst-window.ts`, DOM-typed) owns exactly one thing here: mounting
// `root.el` into its `.hostEl()` rail host — it never reaches inside.
//
// `cb` drives undo/save through:
//   cb.beginEdit() — snapshot for undo at the START of a drag gesture
//   cb.preview()   — re-render the canvas only (no undo, no save)
//   cb.endEdit()   — mark dirty + schedule save at gesture end
//   cb.commit(fn)  — discrete change: undo + fn + canvas + save + rebuild
//   cb.onSelect(id), cb.saveStyle(), cb.applyStyle(style)
//
// Domain shapes (BurstFill/BurstStroke/BurstEffect/BurstStyle/BurstSymbol/
// BurstSlice/BurstObj/BurstLayer/BurstDoc) are the canonical structural types
// for what a panel reads/mutates — burst-window.ts imports them and extends
// the object/layer/doc/symbol shapes with the extra geometry fields its
// canvas interaction needs (x/y/w/h/points/text/…), same "structural
// interface at the import site" posture the driver already used for model.js.

import {
  RBox as Box,
  Span,
  Button,
  GhostButton,
  IconButton,
  Select,
  Input,
  Label,
  type RWidget as Widget,
  SectionHeader,
  signal,
  bindRetained as bindWidget,
  accentColor,
  foregroundColor,
  accentColor as accent,
  foregroundColor as fg,
  hexColor as hex,
  inputColor as input,
  transparentColor as transparent,
  buttonColor as bgButton,
  type SelectOption,
} from "../../../sdk/gui/toolkit.ts";
import {
  convertFill,
  addEffect,
  removeEffect,
  moveEffect,
  alignInDoc,
  alignObjects,
  distributeObjects,
} from "./model.ts";

// ── Domain shapes (the panel-facing subset — see file header) ──────────
export type BurstId = number | string;

export interface BurstFillStop {
  offset: number;
  color: string;
}
export type BurstFill =
  | { type: "solid"; color: string }
  | { type: "linear"; angle?: number; stops: BurstFillStop[] }
  | { type: "radial"; stops: BurstFillStop[] };

export interface BurstStroke {
  color: string;
  width: number;
  align?: "center" | "inside" | "outside";
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  dash?: number[] | null;
}

export type BurstEffect =
  | { type: "shadow"; color: string; blur: number; dx: number; dy: number }
  | { type: "glow"; color: string; blur: number }
  | { type: "blur"; amount: number }
  | { type: "adjust"; brightness: number; saturation: number };

export interface BurstStyle {
  name: string;
  fill?: BurstFill | null;
  stroke?: BurstStroke | null;
  effects?: BurstEffect[];
}

export interface BurstSymbol {
  id: BurstId;
  name: string;
  w: number;
  h: number;
}

export interface BurstSlice {
  id: BurstId;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BurstObj {
  id: BurstId;
  kind: string;
  name?: string;
  rotation?: number;
  opacity?: number;
  fill?: BurstFill | null;
  stroke?: BurstStroke | null;
  effects?: BurstEffect[];
  styleRef?: string;
  symbolId?: BurstId;
}

export interface BurstLayer {
  id: BurstId;
  name?: string;
  visible: boolean;
  locked: boolean;
  objects: BurstObj[];
}

export interface BurstDoc {
  width: number;
  height: number;
  layers: BurstLayer[];
  slices: BurstSlice[];
  styles: BurstStyle[];
  symbols?: BurstSymbol[];
  bg?: string | null;
}

export interface BurstPanelsCallbacks {
  onSelect(id: BurstId | null): void;
  addLayer(): void;
  deleteLayer(): void;
  toggleLayerVisible(id: BurstId): void;
  toggleLayerLocked(id: BurstId): void;
  activateLayer(id: BurstId): void;
  beginEdit(): void;
  preview(): void;
  endEdit(): void;
  commit(fn: (obj: BurstObj) => void): void;
  commitDoc(fn: (doc: BurstDoc) => void): void;
  commitMany(fn: (objs: BurstObj[], doc: BurstDoc) => void): void;
  saveStyle(): void;
  applyStyle(style: BurstStyle): void;
  booleanOp(op: string): void;
  createSymbol(): void;
  placeInstance(symbolId: BurstId): void;
  deleteSymbol(symbolId: BurstId): void;
  editSymbol(): void;
  exportSlice(slice: BurstSlice): void;
  deleteSlice(id: BurstId): void;
}

export interface BurstPanelsHandle {
  root: Widget;
  renderProps(objs: BurstObj[], doc: BurstDoc): void;
  renderLayers(doc: BurstDoc, selectedId: BurstId | null, activeLayerId: BurstId | null): void;
}

// model.ts (the pure scene-graph core) re-derives its own structural BurstObj
// per call site from a tangle of duplicated imports (a pre-existing issue in
// that file, out of scope here) — some resolve to burst-window.ts's superset
// BurstObj (extra x/y/w/h/… geometry fields) rather than this file's canonical
// panel-facing shape. The panel only ever reads/mutates the canonical fields,
// so a same-object cast at the seam is safe (no behavior change, just satisfies
// whichever structural shape that particular model.ts signature landed on).
// Unconstrained — no generic function-shape bound needed — because the
// target parameter type is always supplied explicitly at the call site as
// `Parameters<typeof someModelFn>[N]`, e.g. `asModelArg<Parameters<typeof
// alignInDoc>[0]>(obj)`.
function asModelArg<T>(obj: BurstObj): T {
  return obj as unknown as T;
}
function asModelDoc<T>(doc: BurstDoc): T {
  return doc as unknown as T;
}
function asModelArgs<T>(objs: BurstObj[]): T {
  return objs as unknown as T;
}

// ── Small recipes shared by every panel row (measured against the classic
// rev's computed styles, not just its stylesheet — see gui-apps.md's "port
// what painted" note; several classic rules are elementwide `opacity`, not
// color-alpha, and the default icon button's real box is 26×20 (padding from
// the global `button` rule wins over the classic `.burst-icon-btn`'s
// unmatched `width:20px` in a flex min-content situation) — reproduced here
// via explicit sizing rather than re-deriving the same cascade quirk. ──────

/** A label + control property row (`.burst-prop-row`/`.burst-prop-label`):
 *  natural-width dim label pinned left, control pushed to the row's far edge. */
function row(label: string, control: Widget): Box {
  return new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .child(new Label(label).flexNone().textAlign("left").opacity(0.8))
    .child(control);
}

/** A sub-section caption (`.burst-prop-sub`) — uppercase dim label with a
 *  top hairline, elementwide-dimmed (not color-alpha) so an appended trailing
 *  control (Effects' "+ Add") dims along with the text. */
function sectionTitle(text: string): Box {
  return new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .mT(6)
    .padT(4)
    .borderTop(fg(0.12))
    .uppercase()
    .opacity(0.6)
    .child(new SectionHeader(text).letterSpacing(0.04));
}

/** The Properties/Layers band header (`.burst-section-head`). */
function sectionHead(text: string, opts: { sticky?: boolean; trailing?: Widget } = {}): Box {
  const head = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .padX(8)
    .padY(4)
    .size(13)
    .uppercase()
    .letterSpacing(0.05)
    .opacity(0.7)
    .bg(fg(0.05))
    .child(new Span(text));
  if (opts.trailing) head.child(opts.trailing);
  if (opts.sticky) head.sticky(0).z(1);
  return head;
}

/** A live-preview color swatch input (`.burst-prop-color`): `input` fires
 *  live while dragging (begins an undo edit on the first change), `change`
 *  commits the gesture. */
function colorInput(get: () => string, set: (v: string) => void, cb: BurstPanelsCallbacks): Input {
  const i = new Input({ bare: true })
    .type("color")
    .w(44)
    .h(22)
    .padX(0)
    .padY(0)
    .border(foregroundColor(0.3))
    .bg(transparent())
    .cursor("pointer")
    .value(get() || "#000000");
  let editing = false;
  i.onInput((v) => {
    if (!editing) {
      cb.beginEdit();
      editing = true;
    }
    set(v);
    cb.preview();
  });
  i.onCommit(() => {
    editing = false;
    cb.endEdit();
  });
  return i;
}

/** A live-preview numeric input (`.burst-prop-num`) — same begin/preview/end
 *  gesture contract as `colorInput`. The base sheet's `input[type=number]`
 *  rule supplies the face; only the classic's `width:64px` override matters. */
function numberInput(
  get: () => number,
  set: (n: number) => void,
  cb: BurstPanelsCallbacks,
  opts: { min?: number; step?: number } = {},
): Input {
  const i = new Input({ bare: true }).type("number").numericBounds(opts).w(64);
  i.value(String(get()));
  let editing = false;
  i.onInput((v) => {
    if (!editing) {
      cb.beginEdit();
      editing = true;
    }
    set(Number(v));
    cb.preview();
  });
  i.onCommit(() => {
    editing = false;
    cb.endEdit();
  });
  return i;
}

function selectField(
  options: SelectOption[],
  value: string,
  onChange: (v: string) => void,
): Select {
  return new Select(options).value(value).minW(92).onChange(onChange);
}

/** A compact 26×20 icon affordance (`.burst-icon-btn`) — the real painted
 *  size (see the file-header note), not the class's declared 20×20. The
 *  helper consumes every activation so layer controls never trigger the
 *  layer-head row's own click handler. */
function iconButton(glyph: string, title: string, onClick: () => void): IconButton {
  return new IconButton(glyph, title)
    .w(26)
    .h(20)
    .minW(0)
    .padX(0)
    .padY(0)
    .rounded(0)
    .iconSize(14)
    .hover((s) => s.bg(foregroundColor(0.1)))
    .onClick(() => {
      onClick();
      return { type: "consume" };
    });
}

const ALIGN_GLYPHS: ReadonlyArray<[string, string, string]> = [
  ["align-left", "Left", "left"],
  ["align-middle", "Center", "hcenter"],
  ["align-right", "Right", "right"],
  ["align-top", "Top", "top"],
  ["align-middle-vert", "Middle", "vcenter"],
  ["align-bottom", "Bottom", "bottom"],
];

/** The 6-button align row (`.burst-align-bar .burst-icon-btn` — genuinely
 *  26×20 here since 26 exactly fits the icon+border, unlike the default
 *  case), shared by "Align to canvas" (single object) and "Align" (multi). */
function alignBar(onPick: (where: string) => void): Box {
  const bar = new Box().flexRow().gap(2).mT(4);
  for (const [glyph, title, where] of ALIGN_GLYPHS) {
    bar.child(
      iconButton(glyph, title, () => onPick(where))
        .w(26)
        .h(24)
        .border(foregroundColor(0.2)),
    );
  }
  return bar;
}

function boolButton(label: string, onClick: () => void): Button {
  return new Button(label).minW(0).flex("1 1 calc(50% - 3px)").onClick(onClick);
}

function fxLabel(type: string): string {
  const labels: Record<string, string> = {
    shadow: "Drop Shadow",
    glow: "Glow",
    blur: "Blur",
    adjust: "Color Adjust",
  };
  return labels[type] || type;
}

function styleSwatchColor(fill: BurstFill | null | undefined): string {
  if (!fill) return "transparent";
  if (fill.type === "solid") return fill.color;
  return fill.stops[0]?.color ?? "transparent";
}

// ── Properties body — one function per classic `build*Section` ─────────

function buildMultiArrange(container: Box, list: BurstObj[], cb: BurstPanelsCallbacks): void {
  container.child(sectionTitle(`${list.length} selected`));
  container.child(sectionTitle("Align"));
  container.child(
    alignBar((where) =>
      cb.commitMany((objs) =>
        alignObjects(asModelArgs<Parameters<typeof alignObjects>[0]>(objs), where),
      ),
    ),
  );

  if (list.length >= 3) {
    container.child(sectionTitle("Distribute"));
    const dbar = new Box().flexRow().gap(2).mT(4);
    dbar.child(
      iconButton("align-middle", "Horizontally", () =>
        cb.commitMany((objs) =>
          distributeObjects(asModelArgs<Parameters<typeof distributeObjects>[0]>(objs), "h"),
        ),
      )
        .w(26)
        .h(24)
        .border(foregroundColor(0.2)),
    );
    dbar.child(
      iconButton("align-middle-vert", "Vertically", () =>
        cb.commitMany((objs) =>
          distributeObjects(asModelArgs<Parameters<typeof distributeObjects>[0]>(objs), "v"),
        ),
      )
        .w(26)
        .h(24)
        .border(foregroundColor(0.2)),
    );
    container.child(dbar);
  }

  container.child(sectionTitle("Combine"));
  const bbar = new Box().flexRow().flexWrap("wrap").gap(3).mT(4);
  bbar
    .child(boolButton("Union", () => cb.booleanOp("union")))
    .child(boolButton("Subtract", () => cb.booleanOp("subtract")))
    .child(boolButton("Intersect", () => cb.booleanOp("intersect")))
    .child(boolButton("Exclude", () => cb.booleanOp("exclude")));
  container.child(bbar);
}

function buildSymbolButton(container: Box, isInstance: boolean, cb: BurstPanelsCallbacks): void {
  container.child(sectionTitle("Symbol"));
  const bar = new Box().flexRow().flexWrap("wrap").gap(3).mT(4);
  bar.child(boolButton("Create symbol", () => cb.createSymbol()));
  if (isInstance) bar.child(boolButton("Edit symbol", () => cb.editSymbol()));
  container.child(bar);
}

function buildDocSection(container: Box, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  container.child(sectionTitle("Document"));
  container.child(
    row(
      "Width",
      numberInput(
        () => doc.width,
        (n) => (doc.width = Math.max(1, Math.round(n))),
        cb,
        { min: 1, step: 10 },
      ),
    ),
  );
  container.child(
    row(
      "Height",
      numberInput(
        () => doc.height,
        (n) => (doc.height = Math.max(1, Math.round(n))),
        cb,
        { min: 1, step: 10 },
      ),
    ),
  );
  container.child(
    row(
      "Background",
      selectField(
        [
          { value: "color", label: "Color" },
          { value: "transparent", label: "Transparent" },
        ],
        doc.bg ? "color" : "transparent",
        (v) => cb.commitDoc((d) => (d.bg = v === "transparent" ? null : d.bg || "#ffffff")),
      ),
    ),
  );
  if (doc.bg) {
    const bgDoc = doc;
    container.child(
      row(
        "Color",
        colorInput(
          () => bgDoc.bg as string,
          (c) => (bgDoc.bg = c),
          cb,
        ),
      ),
    );
  }
}

function buildSymbolsSection(container: Box, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  const symbols = doc.symbols || [];
  if (!symbols.length) return;
  container.child(sectionTitle("Symbols"));
  for (const s of symbols) {
    const name = new Span(`${s.name} (${Math.round(s.w)}×${Math.round(s.h)})`).opacity(0.85);
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(iconButton("plus", "Place instance", () => cb.placeInstance(s.id)))
      .child(iconButton("close", "Delete symbol", () => cb.deleteSymbol(s.id)));
    container.child(
      new Box()
        .flexRow()
        .items("center")
        .justify("between")
        .gap(6)
        .padY(1)
        .child(name)
        .child(tools),
    );
  }
}

function buildSlicesSection(container: Box, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  const slices = doc.slices || [];
  if (!slices.length) return;
  container.child(sectionTitle("Slices"));
  for (const s of slices) {
    const name = new Span(`${s.name} (${s.w}×${s.h})`).opacity(0.85);
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(iconButton("download", "Export PNG", () => cb.exportSlice(s)))
      .child(iconButton("close", "Delete slice", () => cb.deleteSlice(s.id)));
    container.child(
      new Box()
        .flexRow()
        .items("center")
        .justify("between")
        .gap(6)
        .padY(1)
        .child(name)
        .child(tools),
    );
  }
}

function buildArrangeSection(
  container: Box,
  obj: BurstObj,
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): void {
  container.child(sectionTitle("Align to canvas"));
  container.child(
    alignBar((where) =>
      cb.commit(() =>
        alignInDoc(
          asModelArg<Parameters<typeof alignInDoc>[0]>(obj),
          asModelDoc<Parameters<typeof alignInDoc>[1]>(doc),
          where,
        ),
      ),
    ),
  );
}

function buildFillSection(container: Box, obj: BurstObj, cb: BurstPanelsCallbacks): void {
  const fill = obj.fill;
  if (!fill) return;
  container.child(sectionTitle("Fill"));
  container.child(
    row(
      "Type",
      selectField(
        [
          { value: "solid", label: "Solid" },
          { value: "linear", label: "Linear" },
          { value: "radial", label: "Radial" },
        ],
        fill.type,
        (v) => cb.commit(() => (obj.fill = convertFill(fill, v) as BurstFill)),
      ),
    ),
  );
  if (fill.type === "solid") {
    const solid = fill;
    container.child(
      row(
        "Color",
        colorInput(
          () => solid.color,
          (c) => (solid.color = c),
          cb,
        ),
      ),
    );
  } else {
    const gradient = fill;
    gradient.stops.forEach((stop, i) => {
      container.child(
        row(
          i === 0 ? "Start" : i === gradient.stops.length - 1 ? "End" : `Stop ${i}`,
          colorInput(
            () => stop.color,
            (c) => (stop.color = c),
            cb,
          ),
        ),
      );
    });
    if (gradient.type === "linear") {
      const linear = gradient;
      container.child(
        row(
          "Angle",
          numberInput(
            () => linear.angle ?? 90,
            (n) => (linear.angle = n),
            cb,
            { step: 15 },
          ),
        ),
      );
    }
  }
}

function buildStrokeSection(container: Box, obj: BurstObj, cb: BurstPanelsCallbacks): void {
  const stroke = obj.stroke;
  if (!stroke) return;
  container.child(sectionTitle("Stroke"));
  container.child(
    row(
      "Color",
      colorInput(
        () => stroke.color,
        (c) => (stroke.color = c),
        cb,
      ),
    ),
  );
  container.child(
    row(
      "Width",
      numberInput(
        () => stroke.width,
        (n) => (stroke.width = Math.max(0, n)),
        cb,
        {
          min: 0,
          step: 1,
        },
      ),
    ),
  );
  container.child(
    row(
      "Align",
      selectField(
        [
          { value: "center", label: "Center" },
          { value: "inside", label: "Inside" },
          { value: "outside", label: "Outside" },
        ],
        stroke.align || "center",
        (v) => cb.commit(() => (stroke.align = v as BurstStroke["align"])),
      ),
    ),
  );
  container.child(
    row(
      "Cap",
      selectField(
        [
          { value: "butt", label: "Butt" },
          { value: "round", label: "Round" },
          { value: "square", label: "Square" },
        ],
        stroke.cap || "butt",
        (v) => cb.commit(() => (stroke.cap = v as BurstStroke["cap"])),
      ),
    ),
  );
  container.child(
    row(
      "Join",
      selectField(
        [
          { value: "miter", label: "Miter" },
          { value: "round", label: "Round" },
          { value: "bevel", label: "Bevel" },
        ],
        stroke.join || "miter",
        (v) => cb.commit(() => (stroke.join = v as BurstStroke["join"])),
      ),
    ),
  );
  container.child(
    row(
      "Dashed",
      selectField(
        [
          { value: "no", label: "No" },
          { value: "yes", label: "Yes" },
        ],
        stroke.dash?.length ? "yes" : "no",
        (v) => cb.commit(() => (stroke.dash = v === "yes" ? [4, 3] : null)),
      ),
    ),
  );
}

function buildEffectParams(container: Box, fx: BurstEffect, cb: BurstPanelsCallbacks): void {
  if (fx.type === "shadow" || fx.type === "glow") {
    container.child(
      row(
        "Color",
        colorInput(
          () => fx.color,
          (c) => (fx.color = c),
          cb,
        ),
      ),
    );
    container.child(
      row(
        "Blur",
        numberInput(
          () => fx.blur,
          (n) => (fx.blur = Math.max(0, n)),
          cb,
          { min: 0, step: 1 },
        ),
      ),
    );
    if (fx.type === "shadow") {
      container.child(
        row(
          "Offset X",
          numberInput(
            () => fx.dx,
            (n) => (fx.dx = n),
            cb,
            { step: 1 },
          ),
        ),
      );
      container.child(
        row(
          "Offset Y",
          numberInput(
            () => fx.dy,
            (n) => (fx.dy = n),
            cb,
            { step: 1 },
          ),
        ),
      );
    }
  } else if (fx.type === "blur") {
    container.child(
      row(
        "Amount",
        numberInput(
          () => fx.amount,
          (n) => (fx.amount = Math.max(0, n)),
          cb,
          {
            min: 0,
            step: 1,
          },
        ),
      ),
    );
  } else if (fx.type === "adjust") {
    container.child(
      row(
        "Brightness",
        numberInput(
          () => Math.round(fx.brightness * 100),
          (n) => (fx.brightness = Math.max(0, n / 100)),
          cb,
          { min: 0, step: 10 },
        ),
      ),
    );
    container.child(
      row(
        "Saturation",
        numberInput(
          () => Math.round(fx.saturation * 100),
          (n) => (fx.saturation = Math.max(0, n / 100)),
          cb,
          { min: 0, step: 10 },
        ),
      ),
    );
  }
}

function buildEffectsSection(container: Box, obj: BurstObj, cb: BurstPanelsCallbacks): void {
  const addSelect = selectField(
    [
      { value: "", label: "+ Add" },
      { value: "shadow", label: "Drop Shadow" },
      { value: "glow", label: "Glow" },
      { value: "blur", label: "Blur" },
      { value: "adjust", label: "Color Adjust" },
    ],
    "",
    (v) => {
      if (v) cb.commit(() => addEffect(asModelArg<Parameters<typeof addEffect>[0]>(obj), v));
    },
  ).minW(72);
  container.child(sectionTitle("Effects").child(addSelect));

  (obj.effects || []).forEach((fx, i) => {
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(
        iconButton("chevron-up", "Move up", () =>
          cb.commit(() => moveEffect(asModelArg<Parameters<typeof moveEffect>[0]>(obj), i, -1)),
        ),
      )
      .child(
        iconButton("chevron-down", "Move down", () =>
          cb.commit(() => moveEffect(asModelArg<Parameters<typeof moveEffect>[0]>(obj), i, 1)),
        ),
      )
      .child(
        iconButton("close", "Remove", () =>
          cb.commit(() => removeEffect(asModelArg<Parameters<typeof removeEffect>[0]>(obj), i)),
        ),
      );
    container.child(
      new Box()
        .flexRow()
        .items("center")
        .justify("between")
        .mT(4)
        .weight(700)
        .child(new Span(fxLabel(fx.type)))
        .child(tools),
    );
    buildEffectParams(container, fx, cb);
  });
}

function buildStylesSection(
  container: Box,
  obj: BurstObj,
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): void {
  container.child(sectionTitle("Styles"));
  container.child(
    new Button("Save selection as style…")
      .w("100%")
      .mT(4)
      .onClick(() => cb.saveStyle()),
  );
  const styles = doc.styles || [];
  if (styles.length) {
    const list = new Box().flexRow().flexWrap("wrap").gap(4).mT(4);
    for (const st of styles) {
      const swatchColor = styleSwatchColor(st.fill);
      const swatch = new Box()
        .flexNone()
        .w(12)
        .h(12)
        .border(foregroundColor(0.3))
        .bg(swatchColor === "transparent" ? transparent() : hex(swatchColor));
      const chip = new GhostButton()
        .inlineFlex()
        .gap(4)
        .padX(6)
        .padY(2)
        .border(foregroundColor(0.25))
        .bg(input())
        .cursor("pointer")
        .when(obj.styleRef === st.name, (b) => b.border(accentColor(0.8)).bg(accentColor(0.15)))
        .child(swatch)
        .child(new Span(st.name))
        .onClick(() => cb.applyStyle(st));
      list.child(chip);
    }
    container.child(list);
  }
}

function buildProps(
  container: Box,
  objs: BurstObj[],
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): void {
  if (objs.length === 0) {
    buildDocSection(container, doc, cb);
    buildSymbolsSection(container, doc, cb);
    buildSlicesSection(container, doc, cb);
    return;
  }
  if (objs.length > 1) {
    buildMultiArrange(container, objs, cb);
    buildSymbolButton(container, false, cb);
    return;
  }
  const obj = objs[0];
  buildArrangeSection(container, obj, doc, cb);
  if (obj.fill) buildFillSection(container, obj, cb);
  if (obj.stroke) buildStrokeSection(container, obj, cb);
  buildEffectsSection(container, obj, cb);
  buildStylesSection(container, obj, doc, cb);
  buildSymbolButton(container, obj.kind === "instance", cb);
  container.child(
    row(
      "Rotation",
      numberInput(
        () => Math.round(obj.rotation || 0),
        (n) => (obj.rotation = ((n % 360) + 360) % 360),
        cb,
        { step: 15 },
      ),
    ),
  );
  container.child(
    row(
      "Opacity",
      numberInput(
        () => Math.round((obj.opacity ?? 1) * 100),
        (n) => (obj.opacity = Math.max(0, Math.min(1, n / 100))),
        cb,
        { min: 0, step: 5 },
      ),
    ),
  );
}

// ── Layers body ──────────────────────────────────────────────────────

function buildLayers(
  container: Box,
  doc: BurstDoc,
  selectedId: BurstId | null,
  activeLayerId: BurstId | null,
  cb: BurstPanelsCallbacks,
): void {
  // Front-most layer at the top of the list.
  for (const layer of [...doc.layers].reverse()) {
    const vis = iconButton(layer.visible ? "eye" : "eye-off", "Show/hide layer", () => {
      cb.toggleLayerVisible(layer.id);
    });
    const lock = iconButton(layer.locked ? "lock" : "unlock", "Lock/unlock layer", () => {
      cb.toggleLayerLocked(layer.id);
    });
    const name = new Span(layer.name ?? "").mL(2).weight(700);
    const head = new Box()
      .flexRow()
      .items("center")
      .gap(2)
      .padX(6)
      .padY(2)
      .cursor("pointer")
      .when(layer.id === activeLayerId, (b) => b.bg(accent(0.18)))
      .child(vis)
      .child(lock)
      .child(name)
      .onClick(() => cb.activateLayer(layer.id));
    container.child(head);

    for (const o of [...layer.objects].reverse()) {
      const isSelected = o.id === selectedId;
      const objRow = new Box()
        .padT(1)
        .padR(6)
        .padB(1)
        .padL(30)
        .cursor("pointer")
        .hover((b) => b.bg(fg(0.06)))
        .when(isSelected, (b) => b.bg(accent(0.2)))
        .text(o.name || o.kind)
        .onClick(() => cb.onSelect(o.id));
      container.child(objRow);
    }
  }
}

// ── Public entry point ──────────────────────────────────────────────

export function createPanelsView(cb: BurstPanelsCallbacks): BurstPanelsHandle {
  const propsState = signal<{ objs: BurstObj[]; doc: BurstDoc } | null>(null);
  const layersState = signal<{
    doc: BurstDoc;
    selectedId: BurstId | null;
    activeLayerId: BurstId | null;
  } | null>(null);

  const propsBody = bindWidget(() => {
    const box = new Box().flexCol().gap(4).padX(8).padY(6);
    const s = propsState.get();
    if (s) buildProps(box, s.objs, s.doc, cb);
    return box;
  });

  const layersBody = bindWidget(() => {
    const box = new Box().flexCol();
    const s = layersState.get();
    if (s) buildLayers(box, s.doc, s.selectedId, s.activeLayerId, cb);
    return box;
  });

  const layerTools = new Box()
    .inlineFlex()
    .gap(1)
    .child(iconButton("plus", "New layer", () => cb.addLayer()))
    .child(iconButton("trash", "Delete layer", () => cb.deleteLayer()));

  const propsSection = new Box()
    .flexCol()
    .flex("0 1 auto")
    .maxH("60%")
    .scrollY()
    .borderBottom(fg(0.15))
    .child(sectionHead("Properties", { sticky: true }))
    .child(propsBody);

  const layersSection = new Box()
    .flexCol()
    .flex("1 1 auto")
    .scrollY()
    .borderBottom(fg(0.15))
    .child(sectionHead("Layers", { trailing: layerTools }))
    .child(layersBody);

  const root = new Box()
    .flexCol()
    .minH(0)
    .h("100%")
    .bg(bgButton())
    .child(propsSection)
    .child(layersSection);

  return {
    root,
    renderProps(objs, doc) {
      propsState.set({ objs, doc });
    },
    renderLayers(doc, selectedId, activeLayerId) {
      layersState.set({ doc, selectedId, activeLayerId });
    },
  };
}
