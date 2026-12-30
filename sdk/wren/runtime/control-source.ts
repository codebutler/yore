import { defined as checkedInvariant } from "../invariants.ts";
// A form's designed controls as Wren — pure source generation, no DOM/VFS
// at load (it reads the generated designer metadata and the layout rules).
//
// A running form builds its own controls: its base class's `build_()` (the
// prelude's formBaseSource) makes each one with its generated class's
// constructor, sets its stored rows with the generated fluent setters
// (`sourceCalls`, widget-control.ts — the same rows `put()` applies in the
// designer), places it with the toolkit's sizing and anchoring (the rules
// in layout.ts, decided here, so the Wren carries literal values) and puts
// it in its container in Tab order, with its z-index carrying the document's
// z-order — exactly what run-view.ts did in TypeScript. The component tray
// (tray-model.ts trayMakerSource) works the same way.
//
// What it emits, per scope (a form, a UserControl's surface, one Repeater
// row): `var` lines making every control, its slots (a SplitView's panes, a
// TabbedPane's pages) before it, then the `child` lines. A UserControl on a
// form is its object (`WrenchParts_.make_(name)`), whose `build_` makes its
// own surface the same way. A Repeater's template controls are built per
// row by `row_<id>_(item)`, which its rows' `each` calls.

import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import type { DesignerControl } from "../bindings/designer.ts";
import { CONTAINER_DESIGN } from "./controls/catalog.ts";
import { builtinControlType, controlShape } from "./controls/registry.ts";
import type { ControlSpec } from "./form-model.ts";
import { parentMap, slotNames } from "./control-tree.ts";
import {
  axisAnchors,
  flowDirection,
  flowOf,
  hostSizing,
  leadControl,
  modesOf,
  realizedModes,
  type ControlModes,
  type FlowProps,
} from "./layout.ts";
import {
  cellTemplate,
  cellTemplatesOf,
  holdsTemplate,
  templateColumns,
  templateControls,
  templateKey,
  templateExtent,
  templateMap,
  rowsRunAcross,
  templateOf,
} from "./repeater-model.ts";
import { STATE_NAMES, lowerStateLook, stateField } from "./state-looks.ts";
import type { PropValue } from "./controls/types.ts";
import { wrenLiteral, wrenString } from "./wren-literal.ts";

/** The classes emitted source names, under the prelude's own names so a
 *  project may still declare a class `Button` or `Color`. */
export const COLOR_CLASS = "WrenchColor_";
export const FONT_CLASS = "WrenchFont_";
export const INSETS_CLASS = "WrenchInsets_";
export const STYLE_CLASS = "WrenchStyle_";
/** The plain container's class (`@wren-role container`). */
export const CONTAINER_CLASS = widgetClass(CONTAINER_DESIGN.widget);

/** The call that puts a control of a set of exclusive options
 *  (`@wren-exclusive-group`, a Radio) in its set, `name` (one per form and
 *  container); none for any other control. */

/** Each control type's own answer to its template's `picks` row: what a
 *  widget of it built from nothing reads, whether or not the type shows the
 *  row (a ListView picks unless told otherwise, with no Selectable row). */
const PICKS_BY_DEFAULT = new Map<string, boolean>();
function picksByDefault(type: string, picks: string): boolean {
  const known = PICKS_BY_DEFAULT.get(type);
  if (known !== undefined) return known;
  const kind = builtinControlType(type);
  let answer = false;
  if (kind) {
    const probe = kind.build("run", {});
    try {
      answer = probe.get(picks) === true;
    } finally {
      probe.dispose();
    }
  }
  PICKS_BY_DEFAULT.set(type, answer);
  return answer;
}

/** Whether a template control's rows may be picked (its template's `picks`
 *  row): bound, stored, or its widget's own answer. No `picks`: never. */
function rowsPicked(spec: ControlSpec): boolean {
  const picks = templateOf(spec.type)?.picks;
  if (picks === undefined) return false;
  if (spec.binds?.[picks] !== undefined) return true;
  const stored = spec.props[picks];
  return stored !== undefined && stored !== null
    ? stored === true
    : picksByDefault(spec.type, picks);
}

/** Whether a template control's rows share the list's length (its
 *  template's `fills` row, stored true): each row then fills an equal part
 *  instead of keeping the template's size. A bound row cannot reshape rows
 *  already built, so only a stored one counts. No `fills`: never. */
function rowsFilled(spec: ControlSpec): boolean {
  const fills = templateOf(spec.type)?.fills;
  return fills !== undefined && spec.props[fills] === true;
}

export function exclusiveGroupCalls(design: DesignerControl, name: string): string[] {
  return design.exclusiveGroup !== undefined
    ? [`.${design.exclusiveGroup}(${wrenString(name)})`]
    : [];
}

/** The name a widget class is imported under (`WrenchWButton_`). */
export function widgetClass(widget: string): string {
  return `WrenchW${widget}_`;
}

const DESIGNS = new Map<string, DesignerControl>(DESIGNER_CONTROLS.map((d) => [d.widget, d]));

/** Source generation must reference controls and variables already admitted into its scope. */
function sourceEntry<V>(entries: ReadonlyMap<string, V>, key: string): V {
  const value = entries.get(key);
  if (value === undefined) throw new Error(`Wren source: missing entry ${key}.`);
  return value;
}

/** The import lines emitted source needs: every widget class `types` names
 *  (the plain container always), Color, Font and Style. */
export function controlImports(types: Iterable<string>): string[] {
  const byModule = new Map<string, Set<string>>();
  const add = (module: string, cls: string) => {
    let set = byModule.get(module);
    if (!set) byModule.set(module, (set = new Set()));
    set.add(cls);
  };
  add(CONTAINER_DESIGN.module, CONTAINER_DESIGN.widget);
  for (const type of types) {
    const design = DESIGNS.get(type);
    if (design) add(design.module, type);
  }
  add("gui/toolkit", "Style");
  return [
    ...[...byModule].map(
      ([module, classes]) =>
        `import ${wrenString(module)} for ${[...classes]
          .map((c) => (c === "Style" ? `Style as ${STYLE_CLASS}` : `${c} as ${widgetClass(c)}`))
          .join(", ")}`,
    ),
    `import "std/color" for Color as ${COLOR_CLASS}`,
    `import "std/font" for Font as ${FONT_CLASS}`,
    `import "std/insets" for Insets as ${INSETS_CLASS}`,
  ];
}

/** A Toolbox type's designer metadata, or null (a UserControl's type). */
function designOf(type: string): DesignerControl | null {
  return DESIGNS.get(type) ?? null;
}

/** What one scope's source is built from. */
export interface ControlScope {
  /** The controls to build here, every depth (a Repeater's template
   *  controls are left out of a form's and given to its rows). */
  readonly controls: readonly ControlSpec[];
  /** The size the top-level controls were drawn against. */
  readonly frame: { readonly width: number; readonly height: number };
  /** The Wren expression of the widget the top-level controls go in. */
  readonly root: string;
  /** The form's name, for its Radio groups. */
  readonly formName: string;
  /** The Wren expression of a control's id for the desktop's scripts and
   *  tests (`controlId`), from its designer id. */
  readonly controlId: (id: string) => string;
  /** Where the source keeps what it made (WrenchPlace_.made_()). */
  readonly made: string;
  /** The Wren expression of the form (or UserControl) the controls are
   *  on: what a UserControl placed here belongs to. */
  readonly self: string;
}

/** The value of one state look's field as a Style call, or null when it
 *  does not lower (lowerStateLook skips it). */
function styleCall(
  key: string,
  value: PropValue,
  fields: Readonly<Record<string, PropValue>>,
): string | null {
  const field = stateField(key);
  if (!field || value === null) return null;
  if (Object.keys(lowerStateLook({ [key]: value })).length === 0) return null;
  const color = () => `${COLOR_CLASS}.parse(${wrenString(String(value))})`;
  switch (key) {
    case "background":
    case "foreground":
      return `${key}(${color()})`;
    case "border":
      return `border(${color()}, 1, "solid")`;
    case "outline": {
      // Its pattern is Outline Style's (lowerStateLook's rule).
      const pattern = lowerStateLook(fields).outline?.pattern ?? "solid";
      return `outline(${color()}, 1, 0, ${wrenString(pattern)})`;
    }
    case "shadow":
      return `shadow(${color()}, 0, 2, 8, 0)`;
    case "opacity":
    case "weight":
    case "cursor":
      return `${key}(${wrenLiteral(value)})`;
    case "underline":
      return value === true ? "underline()" : null;
    default:
      return null;
  }
}

/** A control's state looks (Hover, Pressed, Selected, Focused) as the
 *  generated state-style calls. */
function stateCalls(spec: ControlSpec): string[] {
  const looks = spec.states ?? {};
  const member = {
    hover: "hover",
    pressed: "active",
    selected: "selectedStyle",
    focus: "focusStyle",
  };
  const out: string[] = [];
  for (const state of STATE_NAMES) {
    const fields = looks[state];
    if (!fields) continue;
    const calls = Object.entries(fields).flatMap(([k, v]) => {
      const call = styleCall(k, v, fields);
      return call ? [call] : [];
    });
    if (calls.length) out.push(`.${member[state]}(${STYLE_CLASS}.new().${calls.join(".")})`);
  }
  return out;
}

/** A Wren AxisSizing record. */
function sizingLiteral(sizing: unknown): string {
  return wrenLiteral(sizing);
}

/** The flow calls a Row, Column or flowing Box makes on itself. */
function flowCalls(flow: FlowProps): string {
  const head =
    flow.direction === "grid"
      ? `.gridCols(${String(flow.columns)})`
      : flow.direction === "row"
        ? ".flexRow()"
        : ".flexCol()";
  // A grid's Row Sizes are the Box's own row (gridRowSizes, which the
  // control's stored values already set): nothing more to say here.
  return `${head}.items(${wrenString(flow.align)}).justify(${wrenString(flow.justify)}).gap(${String(flow.gap)}).p(${String(flow.padding)})`;
}

/** A container's own flow, or null (it places its children). */
function ownFlowOf(spec: ControlSpec): FlowProps | null {
  const shape = controlShape(spec.type);
  const direction = shape.flow ?? flowDirection(spec.props, shape.flowBy);
  return direction ? flowOf(direction, spec.props, shape.flowBy) : null;
}

/** A control's axes as it lays them out: a container that places its
 *  children has no content to hug, while a list lays its rows out itself and
 *  hugs them. */
function layoutModes(spec: ControlSpec): ControlModes {
  const places =
    controlShape(spec.type).container && !ownFlowOf(spec) && templateOf(spec.type) === null;
  return realizedModes(modesOf(spec.props), places);
}

/** The control a scope's surface takes its size from, or null. */
function scopeLead(
  controls: readonly ControlSpec[],
  frame: { readonly width: number; readonly height: number },
): ControlSpec | null {
  const parents = parentMap([...controls]);
  return leadControl(
    controls.filter((c) => (parents.get(c.id) ?? null) === null),
    frame,
    layoutModes,
  );
}

/** The source of one scope: `lines` makes and places every control, and
 *  leaves each in `<made>.c[id]`; `slotChildren` says which containers
 *  hold controls in a slot not laid out yet (their first size anchors
 *  them). */
export function scopeSource(scope: ControlScope): string[] {
  const { controls } = scope;
  const lines: string[] = [];
  const parents = parentMap([...controls]);
  const byId = new Map(controls.map((c) => [c.id, c]));
  const v = new Map(controls.map((c, i) => [c.id, `w${String(i)}`]));
  /** Each keyed slot made so far: container id → slot name → var. */
  const keyed = new Map<string, Map<string, string>>();
  /** Each named slot's var: container id → slot name → var. */
  const named = new Map<string, Map<string, string>>();
  let slotSerial = 0;

  /** The slot of its container `spec` sits in (null: none). */
  const slotIn = (spec: ControlSpec): string | null => {
    const up = parents.get(spec.id) ?? null;
    if (up === null) return null;
    const container = sourceEntry(byId, up);
    const design = designOf(container.type);
    // A UserControl's slots are its own (F15.6): the one stored, its first
    // by default — the UserControl's slot_ decides.
    if (!design) return spec.slot ?? null;
    const names = slotNames(container);
    if (!names.length) return null;
    return spec.slot !== undefined && names.includes(spec.slot)
      ? spec.slot
      : checkedInvariant(names[0], "required names[0]");
  };
  const parentFlow = (spec: ControlSpec): FlowProps | null => {
    const up = parents.get(spec.id) ?? null;
    if (up === null || slotIn(spec) !== null) return null;
    return ownFlowOf(sourceEntry(byId, up));
  };
  /** The frame a control was drawn against (null: a slot, whose size only
   *  its layout knows). */
  const designFrame = (spec: ControlSpec): { width: number; height: number } | null => {
    const up = parents.get(spec.id) ?? null;
    if (up === null) return scope.frame;
    if (slotIn(spec) !== null) return null;
    const parent = sourceEntry(byId, up);
    return { width: parent.width, height: parent.height };
  };
  const slotBox = (part: boolean) => {
    const name = `s${String(slotSerial++)}`;
    lines.push(
      `    var ${name} = ${CONTAINER_CLASS}.new().relative().overflow("hidden")${part ? ".grow().minW(0).minH(0)" : `.widthSizing("fill").heightSizing("fill")`}`,
    );
    return name;
  };

  // A surface with one control that hugs takes its size from it (layout.ts).
  const lead = scopeLead(controls, scope.frame);
  if (lead) lines.push(`    ${scope.root}.flexCol().items("start")`);

  // 1. Every control, in document order (its z-order).
  controls.forEach((spec, z) => {
    const w = sourceEntry(v, spec.id);
    const design = designOf(spec.type);
    const shape = controlShape(spec.type);
    const placement: string[] = [];
    const flow = parentFlow(spec);
    const modes = layoutModes(spec);
    if (flow || spec === lead) {
      const sizing = hostSizing(modes, spec, spec === lead ? shape.minSize : undefined);
      placement.push(
        `.relative().widthSizing(${sizingLiteral(sizing.width)}).heightSizing(${sizingLiteral(sizing.height)})`,
      );
      if (flow?.direction === "grid") {
        const span = spec.props.colSpan;
        const n = typeof span === "number" && Number.isInteger(span) && span > 1 ? span : 1;
        placement.push(`.colSpan(${String(n)})`);
      }
    } else {
      const frame = designFrame(spec);
      const sizing = hostSizing(
        frame
          ? modes
          : {
              width: modes.width === "fill" ? "fixed" : modes.width,
              height: modes.height === "fill" ? "fixed" : modes.height,
            },
        spec,
        shape.minSize,
      );
      const anchors = frame ? axisAnchors(spec.props) : { horizontal: "start", vertical: "start" };
      placement.push(
        `.widthSizing(${sizingLiteral(sizing.width)}).heightSizing(${sizingLiteral(sizing.height)}).anchored(${wrenLiteral(
          {
            x: spec.x,
            y: spec.y,
            width: spec.width,
            height: spec.height,
            frameWidth: frame?.width ?? 0,
            frameHeight: frame?.height ?? 0,
            ...anchors,
          },
        )})`,
      );
    }
    placement.push(`.z(${String(z)})`);
    if (!design) {
      // A UserControl: its object, which builds its own surface.
      lines.push(
        `    var ${w}p = WrenchParts_.make_(${wrenString(spec.type)})`,
        `    ${w}p.place_(${scope.self}, ${scope.controlId(spec.id)}, ${wrenLiteral(spec.props)})`,
        `    var ${w} = ${w}p.surface_${placement.join("")}.controlId(${scope.controlId(spec.id)})`,
        `    ${scope.made}["c"][${wrenString(spec.id)}] = ${w}p`,
        `    ${scope.made}["parts"].add(${w}p)`,
      );
      return;
    }
    // Its constructor's slots (a SplitView's panes) exist before it.
    const args: (string | undefined)[] = [];
    const slots = new Map<string, string>();
    for (const s of design.slots)
      if (s.via.kind === "constructor") {
        const box = slotBox(true);
        slots.set(s.name, box);
        args[s.via.index] = box;
      }
    const kind = checkedInvariant(
      builtinControlType(spec.type),
      "required builtinControlType(spec.type)",
    );
    if (!kind.sourceCalls) throw new Error(`Wren source: ${spec.type} has no source generator.`);
    const calls = kind.sourceCalls(spec.props, {
      color: COLOR_CLASS,
      font: FONT_CLASS,
      insets: INSETS_CLASS,
    });
    const group = exclusiveGroupCalls(
      design,
      `wrench-${scope.formName}-${parents.get(spec.id) ?? "form"}`,
    );
    const own = ownFlowOf(spec);
    const tail = [
      // A container clips what is placed in it; a template container places
      // nothing (its template is its rows' pattern) and scrolls its own rows.
      // The clip comes first, so a container's own rows that scroll it win.
      ...(shape.container && !holdsTemplate(spec.type) ? ['.overflow("hidden")'] : []),
      ...calls,
      ...group,
      ...stateCalls(spec),
      ...placement,
      ...(own && !shape.ownFlow ? [flowCalls(own)] : []),
      `.controlId(${scope.controlId(spec.id)})`,
    ];
    lines.push(
      `    var ${w} = ${widgetClass(design.widget)}.new(${Array.from(args, (a) => a ?? "null").join(", ")})${tail.join("")}`,
    );
    // Its setter slots (an Artboard's surface) fill what it gives them.
    for (const s of design.slots)
      if (s.via.kind === "setter") {
        const box = slotBox(false);
        slots.set(s.name, box);
        lines.push(`    ${w}.${s.via.member}(${box})`);
      }
    if (slots.size) named.set(spec.id, slots);
    lines.push(`    ${scope.made}["c"][${wrenString(spec.id)}] = ${w}`);
    const g = spec.props.group;
    if (typeof g === "string" && g !== "")
      lines.push(`    WrenchPlace_.group_(${scope.made}, ${wrenString(g)}, ${w})`);
    // A container's slots, for this.add(c, container, slot) at run time.
    if (design.slots.length)
      lines.push(
        `    ${scope.made}["slots"].add([${w}, {${[...slots].map(([n, b]) => `${wrenString(n)}: ${b}`).join(", ")}}, ${keyedMaker(design, w)}, ${wrenLiteral(slotNames(spec))}])`,
      );
    if (shape.container) lines.push(`    ${scope.made}["containers"].add(${w})`);
  });

  /** The widget control `spec` goes in. */
  const frameOf = (spec: ControlSpec): string => {
    const up = parents.get(spec.id) ?? null;
    if (up === null) return scope.root;
    const slot = slotIn(spec);
    const pw = sourceEntry(v, up);
    if (slot === null) return pw;
    const container = sourceEntry(byId, up);
    const design = designOf(container.type);
    if (!design) return `(${pw}p.slot_(${wrenString(slot)}) || ${pw})`;
    const own = named.get(up)?.get(slot);
    if (own) return own;
    // A keyed page (a TabbedPane's tab): made the first time a control
    // goes in it.
    let pages = keyed.get(up);
    if (!pages) {
      pages = new Map();
      keyed.set(up, pages);
    }
    let page = pages.get(slot);
    if (!page) {
      page = `WrenchPlace_.slot_(${scope.made}, ${pw}, ${wrenString(slot)})`;
      pages.set(slot, page);
    }
    return page;
  };

  // 2. Into their containers in Tab order (z-index keeps paint order), and
  // the form's controls list in that order.
  const byTab = controls
    .map((spec, z) => ({ spec, z }))
    .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex || a.z - b.z);
  const watched = new Map<string, string[]>();
  for (const { spec } of byTab) {
    const w = sourceEntry(v, spec.id);
    const frame = frameOf(spec);
    lines.push(`    ${frame}.child(${w})`);
    lines.push(`    ${scope.made}["list"].add(${designOf(spec.type) ? w : `${w}p`})`);
    // A control in a slot sits at its rectangle from the top-left until the
    // slot is first laid out; that size is the frame it is anchored to.
    if (parentFlow(spec) === null && slotIn(spec) !== null) {
      const modes = layoutModes(spec);
      const anchors = axisAnchors(spec.props);
      const min = controlShape(spec.type).minSize;
      const entry = wrenLiteral([
        anchors.horizontal,
        anchors.vertical,
        modes.width,
        modes.height,
        min.width,
        min.height,
      ]);
      const list = watched.get(frame) ?? [];
      list.push(`[${w}, ${entry}]`);
      watched.set(frame, list);
    }
  }
  for (const [frame, entries] of watched)
    lines.push(`    WrenchPlace_.watchSlot_(${frame}, [${entries.join(", ")}])`);
  return lines;
}

/** A keyed slot's maker (a TabbedPane's `pane(name, box)`), as a Wren Fn
 *  that makes the page for a name; null when the container has none. */
function keyedMaker(design: DesignerControl, w: string): string {
  const via = design.slots
    .map((s) => s.via)
    .find((x): x is Extract<typeof x, { kind: "keyed" }> => x.kind === "keyed");
  if (!via) return "null";
  const args: (string | undefined)[] = [];
  args[via.keyIndex] = "name";
  args[via.widgetIndex] = "box";
  return `Fn.new {|name|\n      var box = ${CONTAINER_CLASS}.new().relative().overflow("hidden").grow().minW(0).minH(0)\n      ${w}.${via.member}(${Array.from(args, (a) => a ?? "null").join(", ")})\n      return box\n    }`;
}

/** The controls a form or UserControl builds itself: every one but a
 *  Repeater's template controls (its rows build those). */
export function ownControls(controls: readonly ControlSpec[]): ControlSpec[] {
  const under = templateMap(controls);
  return controls.filter((c) => !under.has(c.id));
}

/** One Repeater row's scope: its template controls, the top-level ones
 *  re-based onto the row (their x/y were relative to the Repeater
 *  already), in a row `size` big. */
export function rowControls(
  controls: readonly ControlSpec[],
  repeater: ControlSpec,
): { readonly controls: ControlSpec[]; readonly size: { width: number; height: number } } {
  const templates = templateControls([...controls], repeater.id);
  const ids = new Set(templates.map((c) => c.id));
  const extent = templateExtent([...controls], repeater);
  const across = rowsRunAcross(repeater);
  const size = across
    ? { width: extent.width, height: repeater.height }
    : { width: repeater.width, height: extent.height };
  return {
    controls: templates.map((c) => {
      const { parent, slot, ...rest } = c;
      const inRow = parent !== undefined && parent !== repeater.id && ids.has(parent);
      return { ...rest, ...(inRow ? { parent, ...(slot ? { slot } : {}) } : {}) };
    }),
    size,
  };
}

/** One template column's cell scope: the controls of the cell template
 *  `container`'s `column` slot, the top-level ones re-based onto the cell
 *  (their x/y were relative to the slot already), in a cell as tall as
 *  they reach. */
export function cellControls(
  controls: readonly ControlSpec[],
  container: ControlSpec,
  column: string,
): { readonly controls: ControlSpec[]; readonly size: { width: number; height: number } } {
  const cell = cellTemplate(controls, container, column);
  const ids = new Set(cell.controls.map((c) => c.id));
  return {
    controls: cell.controls.map((c) => {
      const { parent, slot, ...rest } = c;
      const inCell = parent !== undefined && parent !== container.id && ids.has(parent);
      return { ...rest, ...(inCell ? { parent, ...(slot ? { slot } : {}) } : {}) };
    }),
    size: { width: cell.width, height: cell.height },
  };
}

/** A form's or UserControl's controls class: what `build_` and each
 *  Repeater's row builder are compiled into (the prelude). */
export function buildClassName(name: string): string {
  return `${name}__Build_`;
}

/** The row builder of Repeater `id`. */
export function rowBuilderName(id: string): string {
  // Injective: `_` doubles and any other non-alphanumeric is its code, so
  // `c_1` and `c-1` are two names.
  const spelled = id.replace(/[^A-Za-z0-9]/g, (ch) =>
    ch === "_" ? "__" : `_x${(ch.codePointAt(0) ?? 0).toString(16)}_`,
  );
  return `row_${spelled}_`;
}

/** What a form or UserControl builds. */
export interface BuildUnit {
  /** Its class name (`Form1`, `Rating`). */
  readonly name: string;
  /** A form fills its window; a UserControl is a surface its placing form
   *  sizes and places. */
  readonly kind: "form" | "part";
  readonly controls: readonly ControlSpec[];
  /** The size its controls were drawn against (its designer size). */
  readonly frame: { readonly width: number; readonly height: number };
  /** Its BackColor (a form's window, a row's background). */
  readonly backColor: string | null;
}

/** The background a form's content and its Repeaters' rows paint. */
function backgroundOf(backColor: string | null): string {
  return backColor
    ? `(${COLOR_CLASS}.parse(${wrenString(backColor)}) || ${COLOR_CLASS}.window)`
    : `${COLOR_CLASS}.window`;
}

/** The controls class of one window or UserControl: `build_(form)` makes its
 *  controls on a fresh surface (a window's fills its window), and
 *  `row_<id>_(form, item)` makes one row of each Repeater. */
export function buildClassSource(unit: BuildUnit): string {
  const self = unit.kind === "form" ? "form" : "part";
  // The designer id is a value from the file: spelled as a Wren string of
  // its own (wrenString), never inside the interpolated one.
  const id = (row: boolean) => (designId: string) =>
    row
      ? `("%(${self}.fid_)/" + ${wrenString(designId)} + "@%(key)")`
      : `("%(${self}.fid_)/" + ${wrenString(designId)})`;
  const own = ownControls(unit.controls);
  const lines = [
    `class ${buildClassName(unit.name)} {`,
    `  static build_(${self}) {`,
    "    var made = WrenchPlace_.made_()",
    `    ${self}.made_ = made`,
    // A window's box fills its window, from its designed height: printed, its
    // window's height is its content's, and every control in it is placed,
    // so a box that only filled would print as nothing.
    unit.kind === "form"
      ? `    var root = ${CONTAINER_CLASS}.new().relative().clip().z(0).widthSizing("fill").growAuto().h(${String(unit.frame.height)}).minH(0)`
      : `    var root = ${CONTAINER_CLASS}.new().relative().flexNone().clip().z(0)`,
    `    ${self}.surface_ = root`,
    ...(unit.kind === "form"
      ? [
          `    form.flexCol().fill().background(${backgroundOf(unit.backColor)}).foreground(${COLOR_CLASS}.foreground).child(root)`,
        ]
      : []),
    ...scopeSource({
      controls: own,
      frame: unit.frame,
      root: "root",
      formName: unit.name,
      controlId: id(false),
      made: "made",
      self,
    }),
    "  }",
  ];
  for (const container of unit.controls.filter((c) => cellTemplatesOf(c.type)))
    for (const column of templateColumns(container)) {
      const cell = cellControls(unit.controls, container, column);
      const key = templateKey(container.id, column);
      lines.push(
        `  static ${rowBuilderName(key)}(${self}, item, index) {`,
        "    var at = Signal.rowIndex_",
        "    var key = WrenchPlace_.next_()",
        "    var made = WrenchPlace_.made_()",
        // The cell is one box its controls sit on as on a form: as wide as
        // its column and as tall as the template reaches. It paints nothing
        // and clips nothing of its own: the table's cell does both.
        `    var root = ${CONTAINER_CLASS}.new().relative().widthSizing(${sizingLiteral({ mode: "fill", min: 0 })}).height(${String(cell.size.height)}).z(0)`,
        ...scopeSource({
          controls: cell.controls,
          frame: cell.size,
          root: "root",
          formName: unit.name,
          controlId: id(true),
          made: "made",
          self,
        }),
        "    var named = {}",
        ...cell.controls
          .filter((c) => c.name)
          .map((c) => `    named[${wrenString(c.name)}] = made["c"][${wrenString(c.id)}]`),
        `    WrenchParts_.row_(${self}.fid_, made, root)`,
        `    ${self}.rowWire_(${wrenString(key)}, named, item, at)`,
        `    ${self}.rowBindings_(${wrenString(key)}, named, item, at)`,
        "    return root",
        "  }",
      );
    }
  for (const repeater of unit.controls.filter(
    (c) => holdsTemplate(c.type) && !cellTemplatesOf(c.type),
  )) {
    const row = rowControls(unit.controls, repeater);
    // No template: the widget draws its own default row (prelude.ts's
    // block-less `items`), so there is no row to build.
    if (!row.controls.length && templateOf(repeater.type)?.default !== undefined) continue;
    const { width, height } = row.size;
    const across = rowsRunAcross(repeater);
    // A list whose rows may be picked shows the pick and the pointer the
    // way every list does (ListViewRow's washes): the Repeater marks the
    // picked row selected, and this row box draws it.
    // Rows that share the list's length fill the part their list gives
    // them along it. A row whose one control hugs along the list is as long
    // as that control's content (a post as tall as its text), and the list
    // measures it; any other row is the template's size.
    const lead = scopeLead(row.controls, row.size);
    const hugs = lead !== null && layoutModes(lead)[across ? "width" : "height"] === "hug";
    const along = rowsFilled(repeater)
      ? across
        ? `.widthSizing("fill").height(${String(height)})`
        : `.widthSizing("fill").heightSizing("fill")`
      : `.flexNone()${across ? (hugs ? `.widthSizing("hug")` : `.width(${String(width)})`) : `.widthSizing("fill")`}${hugs && !across ? `.heightSizing("hug")` : `.height(${String(height)})`}`;
    const picking = rowsPicked(repeater)
      ? `.hover(${STYLE_CLASS}.new().background(${COLOR_CLASS}.parse("accent@0.1"))).selectedStyle(${STYLE_CLASS}.new().background(${COLOR_CLASS}.parse("accent@0.2")))`
      : "";
    lines.push(
      `  static ${rowBuilderName(repeater.id)}(${self}, item, index) {`,
      "    var built = System.clock",
      // The row's place now (std/signal's rows_ keeps it as its row moves):
      // its handlers and the formulas that read `index` follow it.
      "    var at = Signal.rowIndex_",
      "    var key = WrenchPlace_.next_()",
      "    var made = WrenchPlace_.made_()",
      // The row is one box its controls sit on as on a form (a host call per
      // setting, so the fewer the better: a long list makes a row per item).
      // It spans the list across (a column's rows are as wide as the list,
      // so the pick's wash is too) and paints nothing of its own: the list
      // shows through, whatever it sits on.
      `    var root = ${CONTAINER_CLASS}.new().relative()${along}.minW(0).minH(0).clip().z(0).foreground(${COLOR_CLASS}.foreground)${picking}`,
      // The row is drawn as it was designed: the list's own row around it
      // (a ListView's, which pads its content) adds no padding, and keeps
      // its hover and pick washes.
      "    Signal.row_.padX(0).padY(0)",
      ...scopeSource({
        controls: row.controls,
        frame: row.size,
        root: "root",
        formName: unit.name,
        controlId: id(true),
        made: "made",
        self,
      }),
      "    var named = {}",
      ...row.controls
        .filter((c) => c.name)
        .map((c) => `    named[${wrenString(c.name)}] = made["c"][${wrenString(c.id)}]`),
      // A UserControl in the row lives with the row (WrenchParts_.row_):
      // it starts before the row's own wiring and bindings, as a form's
      // parts start before the form's.
      `    WrenchParts_.row_(${self}.fid_, made, root)`,
      `    ${self}.rowWire_(${wrenString(repeater.id)}, named, item, at)`,
      `    ${self}.rowBindings_(${wrenString(repeater.id)}, named, item, at)`,
      `    if (WrenchRowsDebug_.on) System.print("[wrench-rows] %(${wrenString(repeater.id)}): row %(index) built in %(((System.clock - built) * 10000).round / 10) ms")`,
      "    return root",
      "  }",
    );
  }
  lines.push("}");
  return lines.join("\n");
}
