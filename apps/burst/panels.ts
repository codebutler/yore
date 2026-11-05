import { calculatedLength, percent, px } from "../../sdk/gui/toolkit.ts";
// Burst — right-rail panels: Properties (fill / stroke / live effects /
// styles of the current selection) and Layers (a per-layer stack of objects).
// DOM-free toolkit widgets: `createPanelsView(cb)` returns the two panel
// bodies (`props`, `layers`) and the Layers header tools, plus two imperative
// setters (`renderProps`/`renderLayers`) that push a fresh snapshot into a
// signal. The view docks the bodies as DockLayout panels — the titled header
// band is the toolkit's `DockPanelFrame`, not something this file draws.
//
// Properties renders through the toolkit's `PropertyGrid` (roadmap I8): each
// render describes the selection as `PropertySection[]` (categories, typed
// rows, and the widgets a row cannot express — align bars, style chips) plus a
// values record, and the grid reports edits back as `{ key, value, phase }`.
// This file keeps a per-key applier table alongside, so the grid never holds a
// getter/setter and every editor still lands on the same undo gesture:
//   cb.beginEdit() — snapshot for undo, once, when a live gesture COMMITS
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
  Box,
  Button,
  PropertyGrid,
  Select,
  type PropertyEdit,
  type PropertySection,
  type PropertySpec,
  type PropertyValue,
  type PropertyValues,
  type Widget,
  signal,
  accentColor,
  foregroundColor,
  accentColor as accent,
  foregroundColor as fg,
  Color,
  inputColor as input,
  transparentColor as transparent,
  buttonColor as bgButton,
  type SelectOption,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import {
  clampDocSize,
  DOC_MIN_SIZE,
  convertFill,
  addEffect,
  removeEffect,
  moveEffect,
  alignInDoc,
  alignObjects,
  distributeObjects,
} from "./model.ts";
import type { HistoryLabel } from "../../sdk/lib/history.ts";

import type {
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstId,
  BurstObj,
  BurstSlice,
  BurstStroke,
  BurstStyle,
} from "./burst-types.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
export type {
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstFillStop,
  BurstId,
  BurstLayer,
  BurstObj,
  BurstSlice,
  BurstStroke,
  BurstStyle,
  BurstSymbol,
} from "./burst-types.ts";

export interface BurstPanelsCallbacks {
  onSelect(id: BurstId | null): void;
  addLayer(): void;
  deleteLayer(): void;
  toggleLayerVisible(id: BurstId): void;
  toggleLayerLocked(id: BurstId): void;
  activateLayer(id: BurstId): void;
  // `label` names the undo step (the History panel).
  beginEdit(label?: HistoryLabel): void;
  preview(): void;
  endEdit(): void;
  commit(fn: (obj: BurstObj) => void, label?: HistoryLabel): void;
  commitDoc(fn: (doc: BurstDoc) => void, label?: HistoryLabel): void;
  commitMany(fn: (objs: BurstObj[], doc: BurstDoc) => void, label?: HistoryLabel): void;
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
  /** The Properties panel body. */
  props: Widget;
  /** The Layers panel body. */
  layers: Widget;
  /** New/Delete layer — the Layers panel's header tools. */
  layerTools: Widget;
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

// ── The Properties description a render produces ──────────────────────
//
// `live` rows (number, color) drive a drag gesture — preview while the value
// moves, one undo step around the whole gesture. Discrete rows (a Select)
// apply through `cb.commit*` themselves, so their applier owns the undo step.

interface PropApplier {
  readonly live: boolean;
  apply(value: PropertyValue): void;
}

interface DraftSection {
  id: string;
  label?: string;
  tools?: Widget[];
  specs: PropertySpec[];
  content: Widget[];
}

interface PropsDescription {
  readonly sections: readonly PropertySection[];
  readonly values: PropertyValues;
  readonly appliers: ReadonlyMap<string, PropApplier>;
  /** Each row's undo step name for a value: "Fill Color → #4a90d9". */
  readonly stepNames: ReadonlyMap<string, (value: PropertyValue) => string>;
}

/** "Fill Color → #4a90d9", "Stroke Width → 3", "Fill Type → Linear". */
function propertyStepName(section: string | undefined, spec: PropertySpec) {
  const name = section && !spec.label.startsWith(section) ? `${section} ${spec.label}` : spec.label;
  return (value: PropertyValue) => {
    const shown =
      spec.kind === "enum"
        ? (spec.options?.find((o) => o.value === String(value))?.label ?? String(value))
        : String(value);
    return `${name} → ${shown}`;
  };
}

/** Collects one Properties render: sections in order, the values that fill
 *  their rows, and how each row's key writes back into the model. */
class PropsSink {
  readonly sections: DraftSection[] = [];
  readonly values: Record<string, PropertyValue> = {};
  readonly appliers = new Map<string, PropApplier>();
  readonly stepNames = new Map<string, (value: PropertyValue) => string>();

  /** `id` names the category across renders, so one the user collapsed stays
   *  collapsed while the selection changes; it defaults to the label. */
  section(label?: string, opts: { id?: string; tools?: Widget[] } = {}): this {
    this.sections.push({
      id: opts.id ?? label ?? `s${this.sections.length}`,
      label,
      tools: opts.tools,
      specs: [],
      content: [],
    });
    return this;
  }

  add(...widgets: Widget[]): this {
    this.#current().content.push(...widgets);
    return this;
  }

  /** A live-preview numeric row — the classic `.burst-prop-num`. */
  num(
    key: string,
    label: string,
    value: number,
    set: (n: number) => void,
    opts: { min?: number; step?: number } = {},
  ): this {
    return this.#row({ kind: "number", key, label, min: opts.min, step: opts.step }, value, {
      live: true,
      apply: (v) => set(Number(v)),
    });
  }

  /** A live-preview color swatch — the classic `.burst-prop-color`. */
  color(key: string, label: string, value: string, set: (v: string) => void): this {
    return this.#row({ kind: "color", key, label }, value || "#000000", {
      live: true,
      apply: (v) => set(String(v)),
    });
  }

  /** A closed choice; `commit` owns its own undo step. */
  choice(
    key: string,
    label: string,
    options: readonly SelectOption[],
    value: string,
    commit: (v: string) => void,
  ): this {
    return this.#row({ kind: "enum", key, label, options }, value, {
      live: false,
      apply: (v) => commit(String(v)),
    });
  }

  describe(): PropsDescription {
    return {
      sections: this.sections,
      values: this.values,
      appliers: this.appliers,
      stepNames: this.stepNames,
    };
  }

  #current(): DraftSection {
    if (!this.sections.length) this.section();
    const section = this.sections[this.sections.length - 1];
    if (!section) throw new Error("Property row requires an active section");
    return section;
  }

  #row(spec: PropertySpec, value: PropertyValue, applier: PropApplier): this {
    const section = this.#current();
    section.specs.push(spec);
    this.values[spec.key] = value;
    this.appliers.set(spec.key, applier);
    this.stepNames.set(spec.key, propertyStepName(section.label, spec));
    return this;
  }
}

// ── Small recipes shared by every panel (measured against the classic
// rev's computed styles, not just its stylesheet — see gui-apps.md's "port
// what painted" note; several classic rules are elementwide `opacity`, not
// color-alpha, and the default icon button's real box is 26×20 (padding from
// the global `button` rule wins over the classic `.burst-icon-btn`'s
// unmatched `width:20px` in a flex min-content situation) — reproduced here
// via explicit sizing rather than re-deriving the same cascade quirk. ──────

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
function iconButton(glyph: string, title: string, onClick: () => void): Button {
  return new Button(title)
    .look("icon")
    .iconName(glyph)
    .w(26)
    .h(20)
    .minW(0)
    .padX(0)
    .padY(0)
    .rounded(0)
    .iconSize(14)
    .hover(new Style().background(foregroundColor(0.1)))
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

function alignName(where: string): string {
  return ALIGN_GLYPHS.find(([, , id]) => id === where)?.[1] ?? where;
}

function boolButton(label: string, onClick: () => void): Button {
  return new Button(label)
    .minW(0)
    .grow()
    .shrink()
    .w(calculatedLength(percent(50), "subtract", px(3)))
    .onClick(onClick);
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

/** The colour a style's swatch shows: its fill, or its first stop — a theme
 *  colour painted as the token, so it follows the accent and mode. */
function styleSwatchColor(fill: BurstFill | null | undefined): Color | null {
  if (!fill) return null;
  return Color.parse(fill.type === "solid" ? fill.color : (fill.stops[0]?.color ?? ""));
}

/** A name + tools row (the Symbols / Slices lists). */
function listRow(text: string, tools: Box): Box {
  return new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(6)
    .padY(1)
    .child(new Text(text).style("inline").opacity(0.85))
    .child(tools);
}

// ── Properties description — one function per classic `build*Section` ──

function buildMultiArrange(sink: PropsSink, list: BurstObj[], cb: BurstPanelsCallbacks): void {
  sink.section(`${list.length} selected`);
  sink
    .section("Align")
    .add(
      alignBar((where) =>
        cb.commitMany(
          (objs) => alignObjects(asModelArgs<Parameters<typeof alignObjects>[0]>(objs), where),
          `Align ${alignName(where)}`,
        ),
      ),
    );

  if (list.length >= 3) {
    const dbar = new Box().flexRow().gap(2).mT(4);
    const distribute = (glyph: string, title: string, axis: "h" | "v") =>
      iconButton(glyph, title, () =>
        cb.commitMany(
          (objs) =>
            distributeObjects(asModelArgs<Parameters<typeof distributeObjects>[0]>(objs), axis),
          `Distribute ${title}`,
        ),
      )
        .w(26)
        .h(24)
        .border(foregroundColor(0.2));
    dbar.child(distribute("align-middle", "Horizontally", "h"));
    dbar.child(distribute("align-middle-vert", "Vertically", "v"));
    sink.section("Distribute").add(dbar);
  }

  const bbar = new Box().flexRow().flexWrap("wrap").gap(3).mT(4);
  bbar
    .child(boolButton("Union", () => cb.booleanOp("union")))
    .child(boolButton("Subtract", () => cb.booleanOp("subtract")))
    .child(boolButton("Intersect", () => cb.booleanOp("intersect")))
    .child(boolButton("Exclude", () => cb.booleanOp("exclude")));
  sink.section("Combine").add(bbar);
}

function buildSymbolButton(sink: PropsSink, isInstance: boolean, cb: BurstPanelsCallbacks): void {
  const bar = new Box().flexRow().flexWrap("wrap").gap(3).mT(4);
  bar.child(boolButton("Create symbol", () => cb.createSymbol()));
  if (isInstance) bar.child(boolButton("Edit symbol", () => cb.editSymbol()));
  sink.section("Symbol").add(bar);
}

function buildDocSection(sink: PropsSink, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  sink.section("Document");
  sink.num("doc.width", "Width", doc.width, (n) => (doc.width = clampDocSize(n)), {
    min: DOC_MIN_SIZE,
    step: 10,
  });
  sink.num("doc.height", "Height", doc.height, (n) => (doc.height = clampDocSize(n)), {
    min: DOC_MIN_SIZE,
    step: 10,
  });
  sink.choice(
    "doc.bg.mode",
    "Background",
    [
      { value: "color", label: "Color" },
      { value: "transparent", label: "Transparent" },
    ],
    doc.bg ? "color" : "transparent",
    (v) => cb.commitDoc((d) => (d.bg = v === "transparent" ? null : d.bg || "#ffffff")),
  );
  const bg = doc.bg;
  if (bg) sink.color("doc.bg.color", "Color", bg, (c) => (doc.bg = c));
}

function buildSymbolsSection(sink: PropsSink, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  const symbols = doc.symbols || [];
  if (!symbols.length) return;
  sink.section("Symbols");
  for (const s of symbols) {
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(iconButton("plus", "Place instance", () => cb.placeInstance(s.id)))
      .child(iconButton("close", "Delete symbol", () => cb.deleteSymbol(s.id)));
    sink.add(listRow(`${s.name} (${Math.round(s.w)}×${Math.round(s.h)})`, tools));
  }
}

function buildSlicesSection(sink: PropsSink, doc: BurstDoc, cb: BurstPanelsCallbacks): void {
  const slices = doc.slices || [];
  if (!slices.length) return;
  sink.section("Slices");
  for (const s of slices) {
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(iconButton("download", "Export PNG", () => cb.exportSlice(s)))
      .child(iconButton("close", "Delete slice", () => cb.deleteSlice(s.id)));
    sink.add(listRow(`${s.name} (${s.w}×${s.h})`, tools));
  }
}

function buildArrangeSection(
  sink: PropsSink,
  obj: BurstObj,
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): void {
  sink
    .section("Align to canvas")
    .add(
      alignBar((where) =>
        cb.commit(
          () =>
            alignInDoc(
              asModelArg<Parameters<typeof alignInDoc>[0]>(obj),
              asModelDoc<Parameters<typeof alignInDoc>[1]>(doc),
              where,
            ),
          `Align ${alignName(where)}`,
        ),
      ),
    );
}

function buildFillSection(sink: PropsSink, obj: BurstObj, cb: BurstPanelsCallbacks): void {
  const fill = obj.fill;
  if (!fill) return;
  sink.section("Fill");
  sink.choice(
    "fill.type",
    "Type",
    [
      { value: "solid", label: "Solid" },
      { value: "linear", label: "Linear" },
      { value: "radial", label: "Radial" },
    ],
    fill.type,
    (v) => cb.commit(() => (obj.fill = convertFill(fill, v) as BurstFill)),
  );
  if (fill.type === "solid") {
    const solid = fill;
    sink.color("fill.color", "Color", solid.color, (c) => (solid.color = c));
  } else {
    const gradient = fill;
    gradient.stops.forEach((stop, i) => {
      const label = i === 0 ? "Start" : i === gradient.stops.length - 1 ? "End" : `Stop ${i}`;
      sink.color(`fill.stop.${i}`, label, stop.color, (c) => (stop.color = c));
    });
    if (gradient.type === "linear") {
      const linear = gradient;
      sink.num("fill.angle", "Angle", linear.angle ?? 90, (n) => (linear.angle = n), { step: 15 });
    }
  }
}

function buildStrokeSection(sink: PropsSink, obj: BurstObj, cb: BurstPanelsCallbacks): void {
  const stroke = obj.stroke;
  if (!stroke) return;
  sink.section("Stroke");
  sink.color("stroke.color", "Color", stroke.color, (c) => (stroke.color = c));
  sink.num("stroke.width", "Width", stroke.width, (n) => (stroke.width = Math.max(0, n)), {
    min: 0,
    step: 1,
  });
  sink.choice(
    "stroke.align",
    "Align",
    [
      { value: "center", label: "Center" },
      { value: "inside", label: "Inside" },
      { value: "outside", label: "Outside" },
    ],
    stroke.align || "center",
    (v) => cb.commit(() => (stroke.align = v as BurstStroke["align"])),
  );
  sink.choice(
    "stroke.cap",
    "Cap",
    [
      { value: "butt", label: "Butt" },
      { value: "round", label: "Round" },
      { value: "square", label: "Square" },
    ],
    stroke.cap || "butt",
    (v) => cb.commit(() => (stroke.cap = v as BurstStroke["cap"])),
  );
  sink.choice(
    "stroke.join",
    "Join",
    [
      { value: "miter", label: "Miter" },
      { value: "round", label: "Round" },
      { value: "bevel", label: "Bevel" },
    ],
    stroke.join || "miter",
    (v) => cb.commit(() => (stroke.join = v as BurstStroke["join"])),
  );
  sink.choice(
    "stroke.dash",
    "Dashed",
    [
      { value: "no", label: "No" },
      { value: "yes", label: "Yes" },
    ],
    stroke.dash?.length ? "yes" : "no",
    (v) => cb.commit(() => (stroke.dash = v === "yes" ? [4, 3] : null)),
  );
}

function buildEffectParams(sink: PropsSink, fx: BurstEffect, i: number): void {
  const key = (name: string) => `fx.${i}.${name}`;
  if (fx.type === "shadow" || fx.type === "glow") {
    sink.color(key("color"), "Color", fx.color, (c) => (fx.color = c));
    sink.num(key("blur"), "Blur", fx.blur, (n) => (fx.blur = Math.max(0, n)), { min: 0, step: 1 });
    if (fx.type === "shadow") {
      sink.num(key("dx"), "Offset X", fx.dx, (n) => (fx.dx = n), { step: 1 });
      sink.num(key("dy"), "Offset Y", fx.dy, (n) => (fx.dy = n), { step: 1 });
    }
  } else if (fx.type === "blur") {
    sink.num(key("amount"), "Amount", fx.amount, (n) => (fx.amount = Math.max(0, n)), {
      min: 0,
      step: 1,
    });
  } else if (fx.type === "adjust") {
    sink.num(
      key("brightness"),
      "Brightness",
      Math.round(fx.brightness * 100),
      (n) => (fx.brightness = Math.max(0, n / 100)),
      { min: 0, step: 10 },
    );
    sink.num(
      key("saturation"),
      "Saturation",
      Math.round(fx.saturation * 100),
      (n) => (fx.saturation = Math.max(0, n / 100)),
      { min: 0, step: 10 },
    );
  }
}

function buildEffectsSection(sink: PropsSink, obj: BurstObj, cb: BurstPanelsCallbacks): void {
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
      if (v)
        cb.commit(
          () => addEffect(asModelArg<Parameters<typeof addEffect>[0]>(obj), v),
          `Add ${fxLabel(v)}`,
        );
    },
  )
    // Compact enough to ride on the grid's 20px category row.
    .minW(72)
    .h(18)
    .padY(0)
    .lineHeight("16px");
  sink.section("Effects", { tools: [addSelect] });

  (obj.effects || []).forEach((fx, i) => {
    const tools = new Box()
      .inlineFlex()
      .gap(1)
      .child(
        iconButton("chevron-up", "Move up", () =>
          cb.commit(
            () => moveEffect(asModelArg<Parameters<typeof moveEffect>[0]>(obj), i, -1),
            `Move ${fxLabel(fx.type)} up`,
          ),
        ),
      )
      .child(
        iconButton("chevron-down", "Move down", () =>
          cb.commit(
            () => moveEffect(asModelArg<Parameters<typeof moveEffect>[0]>(obj), i, 1),
            `Move ${fxLabel(fx.type)} down`,
          ),
        ),
      )
      .child(
        iconButton("close", "Remove", () =>
          cb.commit(
            () => removeEffect(asModelArg<Parameters<typeof removeEffect>[0]>(obj), i),
            `Remove ${fxLabel(fx.type)}`,
          ),
        ),
      );
    sink.section(fxLabel(fx.type), { id: `fx.${i}`, tools: [tools] });
    buildEffectParams(sink, fx, i);
  });
}

function buildStylesSection(
  sink: PropsSink,
  obj: BurstObj,
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): void {
  sink.section("Styles").add(
    new Button("Save selection as style…")
      .w("100%")
      .mT(4)
      .onClick(() => cb.saveStyle()),
  );
  const styles = doc.styles || [];
  if (!styles.length) return;
  const list = new Box().flexRow().flexWrap("wrap").gap(4).mT(4);
  for (const st of styles) {
    const swatchColor = styleSwatchColor(st.fill);
    const swatch = new Box()
      .flexNone()
      .w(12)
      .h(12)
      .border(foregroundColor(0.3))
      .background(swatchColor ?? transparent());
    const chip = new Button().look("ghost").inlineFlex().gap(4).padX(6).padY(2).cursor("pointer");
    if (obj.styleRef === st.name) chip.border(accentColor(0.8)).background(accentColor(0.15));
    else chip.border(foregroundColor(0.25)).background(input());
    chip
      .child(swatch)
      .child(new Text(st.name).style("inline"))
      .onClick(() => cb.applyStyle(st));
    list.child(chip);
  }
  sink.add(list);
}

function describeProps(
  objs: BurstObj[],
  doc: BurstDoc,
  cb: BurstPanelsCallbacks,
): PropsDescription {
  const sink = new PropsSink();
  if (objs.length === 0) {
    buildDocSection(sink, doc, cb);
    buildSymbolsSection(sink, doc, cb);
    buildSlicesSection(sink, doc, cb);
    return sink.describe();
  }
  if (objs.length > 1) {
    buildMultiArrange(sink, objs, cb);
    buildSymbolButton(sink, false, cb);
    return sink.describe();
  }
  const obj = objs[0];
  if (!obj) throw new Error("A single-object panel requires one selected object");
  buildArrangeSection(sink, obj, doc, cb);
  if (obj.fill) buildFillSection(sink, obj, cb);
  if (obj.stroke) buildStrokeSection(sink, obj, cb);
  buildEffectsSection(sink, obj, cb);
  buildStylesSection(sink, obj, doc, cb);
  buildSymbolButton(sink, obj.kind === "instance", cb);
  sink.section("Object");
  sink.num(
    "obj.rotation",
    "Rotation",
    Math.round(obj.rotation || 0),
    (n) => (obj.rotation = ((n % 360) + 360) % 360),
    { step: 15 },
  );
  sink.num(
    "obj.opacity",
    "Opacity",
    Math.round((obj.opacity ?? 1) * 100),
    (n) => (obj.opacity = Math.max(0, Math.min(1, n / 100))),
    { min: 0, step: 5 },
  );
  return sink.describe();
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
    const name = new Text(layer.name ?? "").style("inline").mL(2).weight(700);
    const head = new Box()
      .flexRow()
      .items("center")
      .gap(2)
      .padX(6)
      .padY(2)
      .cursor("pointer")
      .child(vis)
      .child(lock)
      .child(name)
      .onClick(() => cb.activateLayer(layer.id));
    if (layer.id === activeLayerId) head.background(accent(0.18));
    container.child(head);

    for (const o of [...layer.objects].reverse()) {
      const isSelected = o.id === selectedId;
      const objRow = new Box()
        .padT(1)
        .padR(6)
        .padB(1)
        .padL(30)
        .cursor("pointer")
        .hover(new Style().background(fg(0.06)))
        .text(o.name || o.kind)
        .onClick(() => cb.onSelect(o.id));
      if (isSelected) objRow.background(accent(0.2));
      container.child(objRow);
    }
  }
}

// ── Public entry point ──────────────────────────────────────────────

export function createPanelsView(cb: BurstPanelsCallbacks): BurstPanelsHandle {
  const sections = signal<readonly PropertySection[]>([]);
  const values = signal<PropertyValues>({});
  const layersState = signal<{
    doc: BurstDoc;
    selectedId: BurstId | null;
    activeLayerId: BurstId | null;
  } | null>(null);

  let appliers: ReadonlyMap<string, PropApplier> = new Map();
  let stepNames: ReadonlyMap<string, (value: PropertyValue) => string> = new Map();
  // The name of the grid edit being applied. Discrete rows commit through
  // `cb.commit*` inside their applier; this names that step without every
  // applier having to know its own row.
  let naming: string | null = null;
  const named = (label: HistoryLabel | undefined) => label ?? naming ?? undefined;
  const labeled: BurstPanelsCallbacks = {
    ...cb,
    beginEdit: (label) => cb.beginEdit(named(label)),
    commit: (fn, label) => cb.commit(fn, named(label)),
    commitDoc: (fn, label) => cb.commitDoc(fn, named(label)),
    commitMany: (fn, label) => cb.commitMany(fn, named(label)),
  };
  // Keys with a gesture in flight → the value the model held when it started.
  // Previews write straight into the model, so this is the only copy of the
  // pre-gesture value left, and it is what both endings need: a commit rewinds
  // to it before recording (so the one undo step lands on the state the user
  // started from, not on a preview), and a cancel simply restores it.
  const editing = new Map<string, PropertyValue>();

  function onEdit({ key, value, phase }: PropertyEdit): void {
    const applier = appliers.get(key);
    if (!applier) return;
    const stepName = stepNames.get(key)?.(value) ?? null;
    if (!applier.live) {
      if (phase === "commit") {
        naming = stepName;
        try {
          applier.apply(value);
        } finally {
          naming = null;
        }
      }
      return;
    }
    if (!editing.has(key)) {
      const original = values.get()[key];
      if (original === undefined) throw new Error(`Property value is missing for ${key}`);
      editing.set(key, original);
    }
    if (phase === "preview") {
      applier.apply(value);
      cb.preview();
      return;
    }
    const original = editing.get(key);
    editing.delete(key);
    if (original !== undefined) applier.apply(original);
    if (phase === "cancel") {
      // The user backed out. The model is where they found it and nothing
      // reaches the undo stack — an abandoned choice is not an edit.
      cb.preview();
      return;
    }
    cb.beginEdit(stepName ?? undefined);
    applier.apply(value);
    cb.preview();
    cb.endEdit();
    // Live commits never call `renderProps`, so the values signal would keep
    // the pre-gesture colour. The next cancel or undo snapshot must start
    // from the colour that just committed.
    values.set({ ...values.get(), [key]: value });
  }

  const grid = new PropertyGrid().bindSections(sections).bindValues(values).onEdit(onEdit);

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

  const props = new Box().flexCol().grow().minH(0).child(grid);
  const layers = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .scrollY()
    .background(bgButton())
    .child(layersBody);

  return {
    props,
    layers,
    layerTools,
    renderProps(objs, doc) {
      // A live preview has not called beginEdit yet — that happens only on
      // commit — so the model is holding a provisional value and there is no
      // undo snapshot to roll it back. Put the pre-gesture value back before
      // describing the next render, or the preview sticks and a save would
      // persist it. Drop the appliers before the rows tear down: disposing
      // the open swatch cancels, and that report must not land on the newly
      // selected object.
      const previous = appliers;
      const open = [...editing.entries()];
      appliers = new Map();
      stepNames = new Map();
      editing.clear();
      for (const [key, original] of open) previous.get(key)?.apply(original);
      if (open.length) cb.preview();
      const described = describeProps(objs, doc, labeled);
      values.set(described.values);
      sections.set(described.sections);
      appliers = described.appliers;
      stepNames = described.stepNames;
    },
    renderLayers(doc, selectedId, activeLayerId) {
      layersState.set({ doc, selectedId, activeLayerId });
    },
  };
}
