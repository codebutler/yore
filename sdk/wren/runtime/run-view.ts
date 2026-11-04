// Wrench run window body — one running form. UI only: the same
// `types.type(type).build("run", props)` widgets the designer shows, each
// placed itself (Widget.move and its per-axis sizing) at its stored
// rectangle on a form-sized box. The content is
// built when the form LOADS and lives until it unloads; a window is attached
// only while the form shows (runtime.ts mounts one with contentWidth/
// contentHeight equal to the form's client size, so the box fills the body
// exactly). Hiding detaches the content and drops the window, so the next
// show — modal or not — gets a fresh window around the same live controls.
//
// Order: controls are added in TabIndex order, so Tab walks them the way
// the designer numbered them, and each one's z-index carries the z-order
// (the document's control order) — the two no longer fight over DOM order.
// A control inside a container (a Frame, a Box) is placed in
// that container's widget, from its top-left: it moves, hides and clips with it,
// and a disabled container makes everything in it unusable (the toolkit's
// enabled rule, VB6's too). The RadioButtons of one container are one
// native group. A Row or Box lays its controls out in a flow box (the
// toolkit's row/column layout); every other control is anchored in its
// container (Widget.anchored, sdk/gui/anchoring.ts): the layout keeps it
// where its Anchor says as the container — the form, when the user resizes
// its window — changes size. The toolkit reports input through each
// widget's own event subscriptions.

import {
  Box,
  type Widget,
  foregroundColor as fg,
  transparentColor,
  windowColor as bgWindow,
  Window,
} from "../../gui/toolkit.ts";
import { Form } from "../../gui/form.ts";
import { colorOf } from "./controls/appearance.ts";
import {
  controlShape,
  type AnyControlInstance,
  type ControlRegistry,
  type PropValue,
} from "./controls/registry.ts";
import {
  controlById,
  flowOfControl,
  parentMap,
  slotNames,
  stateLooksOf,
  type ControlSpec,
  type FormDoc,
  type Rect,
  type Size,
} from "./form-model.ts";
import {
  axisAnchors,
  flowDirection,
  flowOf,
  modesOf,
  realizedModes,
  type ControlModes,
  type FlowProps,
} from "./layout.ts";
import { applyFlow, flowHost, gridSpan, placedHost, type ControlPlacement } from "./flow-host.ts";

export interface RunControl {
  /** The control as it was when Run began (or as code made it with new());
   *  `name`/`type`/`id` never change. A control made at run time has no
   *  name. */
  readonly spec: ControlSpec;
  readonly instance: AnyControlInstance;
  /** Live geometry: where it was placed, brought up to date from its
   *  widget when the form changes size (and by syncFlow). Code reads the
   *  widget itself (Left, Top, Width, Height), which is always current. */
  rect: Rect;
}

export interface RunView {
  readonly controls: ReadonlyMap<string, RunControl>;
  /** The form-sized box the controls sit on (the body's only child). */
  readonly form: Box;
  /** Put the content in a window (a show), or in another host: a made
   *  visual's full-desktop layer (G5), which the form fills. `seeThrough`:
   *  a form with no BackColor of its own lets what is behind it show (a
   *  wallpaper's desktop) instead of the window colour. */
  attach(window: Window | Widget, options?: { readonly seeThrough?: boolean }): void;
  /** Take the content out of its window, keeping it alive (a hide). */
  detach(): void;
  setRect(id: string, rect: Rect): void;
  /** Spacing, Padding, Justify or Align changed: the flow box and its children follow. */
  setFlow(id: string): void;
  /** Copy a flowed or hugging control's laid-out rectangle into `rect` (a
   *  no-op until it is on screen). */
  syncFlow(id?: string): void;
  /** WidthSizing or HeightSizing changed: the control's host follows. */
  setSizing(id: string): void;
  /** The container a control sits in (null = the form). */
  parentOf(id: string): string | null;

  /** `this.add(b)` / `group1.add(b)`: place a control code made (or took off
   *  a form) on this form, in `parent` (null = the form), at its rect, on
   *  top of its siblings. */
  addControl(control: RunControl, parent: string | null, slot?: string): void;
  /** `b.remove()`: take a control off the form. Its instance lives on (code
   *  still holds it); only its place here goes. */
  removeControl(id: string): RunControl | null;
  /** bringToFront (0: in front of every control) / sendToBack (1: behind them all). */
  setZ(id: string, position: 0 | 1): void;
  setFormSize(width: number, height: number): void;
  /** The form's client area changed size (its window was resized, or code
   *  set Width/Height): the form's anchored controls have followed. */
  onFormResize(fn: (width: number, height: number) => void): void;
  dispose(): void;
}

/** A control's sizing modes as the running control has them now (code may
 *  have changed them). */
function liveModes(control: RunControl): ControlModes {
  const kind = controlShape(control.spec.type);
  return realizedModes(
    modesOf({
      widthSizing: control.instance.get("widthSizing"),
      heightSizing: control.instance.get("heightSizing"),
    }),
    kind.container && !flowOfControl(control.spec),
  );
}

/** A flowing Box's flow props as the running control has them now. */
function liveFlowProps(control: RunControl): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const key of ["gridColumns", "gridRowSizes", "gap", "padding", "justify", "items"])
    out[key] = control.instance.get(key);
  return out;
}

function formPaint(color: string | null) {
  return colorOf(color) ?? bgWindow();
}

export function buildRunView(types: ControlRegistry, doc: FormDoc): RunView {
  let window: Window | Widget | null = null;
  const form = new Box()
    .relative()
    .flexNone()
    .w(doc.form.width)
    .h(doc.form.height)
    .clip()
    // Its own stacking context: sendToBack gives a control a negative z-index,
    // which must stay above the form's background.
    .z(0);
  // The form's BackColor is its window's background (the Form's own, which
  // code sets with `this.background = …`): the form box is transparent.
  /** Each placed control's widget. */
  const hosts = new Map<string, Widget>();
  const controls = new Map<string, RunControl>();
  let front = doc.controls.length;
  let back = -1;
  /** Each placed control's z-index (document order, then bringToFront / sendToBack). */
  const zs = new Map<string, number>();

  // TabIndex order for the tree; z-order (document order) for paint.
  const byTab = doc.controls
    .map((spec, z) => ({ spec, z }))
    .sort((a, b) => a.spec.tabIndex - b.spec.tabIndex || a.z - b.z);
  const parents = parentMap(doc.controls);
  const specOf = (id: string): ControlSpec | undefined =>
    controls.get(id)?.spec ?? controlById(doc, id) ?? undefined;
  /** A container's slots: its own, or — a UserControl's, which only the
   *  project knows (F15.6) — its registry type's. */
  const slotsOf = (spec: ControlSpec): string[] => {
    const own = slotNames(spec);
    return own.length ? own : (types.type(spec.type).slots ?? []).map((x) => x.name);
  };
  /** The slot code put a control in (`this.add(c, split, "b")`). */
  const slotGiven = new Map<string, string>();
  /** A container's slots now: a TabbedPane's are its live tabs (code may
   *  have built it, or changed them). */
  const liveSlots = (id: string): string[] => {
    const spec = specOf(id);
    if (!spec) return [];
    const list = controlShape(spec.type).slotList;
    const instance = controls.get(id)?.instance;
    if (!list || !instance) return slotsOf(spec);
    const value = instance.get(list);
    const fixed = controlShape(spec.type).slots.map((slot) => slot.name);
    return [
      ...fixed,
      ...(typeof value === "string" ? value.split("\n").filter((name) => name !== "") : []),
    ];
  };
  /** The slot of its container control `id` sits in (null: none). */
  const slotIn = (id: string): string | null => {
    const up = parents.get(id) ?? null;
    if (up === null) return null;
    const names = liveSlots(up);
    const wanted = slotGiven.get(id) ?? specOf(id)?.slot;
    return names.length
      ? wanted !== undefined && names.includes(wanted)
        ? wanted
        : names[0]!
      : null;
  };
  const placed: [Widget, string][] = [];
  // Each Row/Column's flow box, over its own face.
  const layers = new Map<string, Widget>();
  const flows = new Map<string, FlowProps>();
  for (const spec of doc.controls) {
    const flow = flowOfControl(spec);
    if (flow) flows.set(spec.id, flow);
  }
  // A slotted child belongs to its slot's layout, even when its container
  // also flows ordinary children. DockLayout's panel and center are examples.
  const parentFlow = (id: string): FlowProps | undefined => {
    const up = parents.get(id) ?? null;
    return up !== null && slotIn(id) === null ? flows.get(up) : undefined;
  };
  /** The form's client size now (the form box's). */
  let formSize: Size = { width: doc.form.width, height: doc.form.height };
  /** Slots (a SplitView's pane) whose size only their layout knows: their
   *  controls are placed from the top-left until it first reports one. */
  const slotSizes = new Map<Widget, Size>();
  const slotWatched = new Set<Widget>();
  const formResized: ((width: number, height: number) => void)[] = [];

  /** Where a placed control goes: `rect` in the frame it sits in, which is
   *  `frame` big (the size `rect` was given against), anchored by its
   *  Anchor — from the top-left only in a slot not laid out yet. */
  function placementOf(control: RunControl, rect: Rect, frame: Size | null): ControlPlacement {
    return {
      rect,
      frame,
      anchors: axisAnchors(control.spec.props),
      min: controlShape(control.spec.type).minSize,
    };
  }
  /** The size of the frame control `id` is placed in, now: the form's or
   *  its container's (null: a slot not laid out yet). */
  function frameSizeNow(id: string): Size | null {
    const up = parents.get(id) ?? null;
    // Attached, the form is its host's client area (content.onResize and
    // setFormSize keep `formSize`); embedded in another form (a UserControl's
    // part), the form box is that form's control, sized and anchored there.
    if (up === null)
      return window !== null ? formSize : { width: form.getWidth(), height: form.getHeight() };
    if (slotIn(id) !== null) {
      const box = frameOf(id);
      watchSlot(box);
      // A slot already on screen (a tab code adds to a shown pane) has the
      // size the layout gave it.
      const now = { width: box.getWidth(), height: box.getHeight() };
      if (!slotSizes.has(box) && box.lifecycle === "mounted" && now.width > 0 && now.height > 0)
        slotSizes.set(box, now);
      return slotSizes.has(box) ? now : null;
    }
    const host = hosts.get(up);
    return host ? { width: host.getWidth(), height: host.getHeight() } : null;
  }
  /** The frame a designed control was drawn in, at design time (null: a
   *  slot, whose size only its layout knows). */
  function designFrame(spec: ControlSpec): Size | null {
    const up = parents.get(spec.id) ?? null;
    if (up === null) return { width: doc.form.width, height: doc.form.height };
    if (slotIn(spec.id) !== null) return null;
    const parent = controlById(doc, up);
    return parent ? { width: parent.width, height: parent.height } : null;
  }
  /** A slot's first laid-out size is the frame its controls were drawn
   *  against: they are anchored to it then, once — the layout follows
   *  every later size. */
  function watchSlot(box: Widget): void {
    if (slotWatched.has(box)) return;
    slotWatched.add(box);
    box.onResize(({ id, width, height }) => {
      if (id !== box.id || slotSizes.has(box) || width <= 0 || height <= 0) return;
      const size = { width: Math.round(width), height: Math.round(height) };
      slotSizes.set(box, size);
      for (const [childId, child] of controls) {
        const host = hosts.get(childId);
        if (!host || slotIn(childId) === null || frameOf(childId) !== box) continue;
        // Until now it sat at its rectangle with a Fill axis Fixed at its size
        // (placedHost with no frame): its designed rectangle, or where code
        // has moved it since.
        placedHost(host, placementOf(child, currentRect(host), size), liveModes(child));
      }
    });
  }
  /** Where a placed control's widget is in its frame now. */
  function currentRect(host: Widget): Rect {
    return {
      x: host.getLeft(),
      y: host.getTop(),
      width: Math.max(1, host.getWidth()),
      height: Math.max(1, host.getHeight()),
    };
  }

  /** Place a control's widget (not yet in its container): at its rect,
   *  wired for input, clipping what a container holds. */
  function hostFor(control: RunControl, z: number, frame: Size | null): Widget {
    const { spec, instance } = control;
    const kind = controlShape(spec.type);
    const flow = parentFlow(spec.id);
    const host = instance.widget.z(z);
    zs.set(spec.id, z);
    if (flow) {
      flowHost(host, control.rect, liveModes(control));
      if (flow.direction === "grid") gridSpan(host, instance.get("colSpan"));
    } else placedHost(host, placementOf(control, control.rect, frame), liveModes(control));
    const own = flows.get(spec.id);
    if (own) {
      // A Row or Box is the flow box its controls go in; a Toolbar
      // lays them out itself.
      if (!kind.ownFlow) applyFlow(host, own);
      layers.set(spec.id, host);
    }
    // Each slot (a SplitView's pane) reports the size its controls were
    // drawn against.
    for (const name of liveSlots(spec.id)) {
      const box = instance.slot?.(name);
      if (box) watchSlot(box);
    }
    // A container clips what is drawn into it.
    if (kind.container) host.overflow("hidden");
    hosts.set(spec.id, host);
    return host;
  }
  /** The widget control `id` goes in: its container's slot, its
   *  Row's/Column's flow box, its container, or the form. */
  const frameOf = (id: string): Widget => {
    const parent = parents.get(id) ?? null;
    if (parent === null) return form;
    const slot = slotIn(id);
    const box = slot === null ? null : controls.get(parent)?.instance.slot?.(slot);
    return box ?? layers.get(parent) ?? hosts.get(parent)!;
  };

  for (const { spec, z } of byTab) {
    const kind = types.type(spec.type);
    const parent = parents.get(spec.id) ?? null;
    const instance = kind.build("run", spec.props, {
      group: `wrench-${doc.form.name}-${parent ?? "form"}`,
      controlId: spec.id,
    });
    instance.setStates(stateLooksOf(spec));
    const control: RunControl = {
      spec,
      instance,
      rect: { x: spec.x, y: spec.y, width: spec.width, height: spec.height },
    };
    controls.set(spec.id, control);
    placed.push([hostFor(control, z, designFrame(spec)), spec.id]);
  }
  // Every host exists before any goes into its container's (a flowing Box's
  // flow box, for their controls).
  for (const [host, id] of placed) frameOf(id).child(host);
  // A printed subtree's root flows to its content's height, and the form's
  // content is all absolutely placed — printed itself it would collapse to
  // nothing. The sheet wraps the fixed-size form, so this.print() gets the
  // form at its own size.
  const sheet = new Box().flexNone().child(form);
  // What a window holds while the form shows: moved as one between windows.
  const content = new Box().flexCol().fill().children([sheet]);
  // The window's client area is the form's: when the user resizes a sizable
  // form's window, the form box follows, and the layout keeps its anchored
  // controls where their anchors say.
  content.onResize(({ id, width, height }) => {
    // Resize bubbles: a control's own resize is not the client area's.
    if (id !== content.id) return;
    const w = Math.round(width),
      h = Math.round(height);
    if (w <= 0 || h <= 0) return;
    formSize = { width: w, height: h };
    form.w(w).h(h);
    // The form's Resize reads where the controls are at this size, not the
    // design-time rectangles.
    adoptFlow();
    for (const fn of formResized) fn(w, h);
  });
  /** A control's live rectangle: where its anchors put it in its frame now
   *  (the widget says, from the frame's size), or — flowed or hugging —
   *  where the toolkit laid its host out. Until the form is on screen there
   *  is nothing to measure, and the stored rectangle stands. */
  function adoptFlow(only?: string): void {
    for (const [id, control] of controls) {
      if (only !== undefined && id !== only) continue;
      const up = parents.get(id) ?? null;
      const modes = liveModes(control);
      const laidOut =
        parentFlow(id) !== undefined || modes.width === "hug" || modes.height === "hug";
      if (!laidOut) {
        const host = hosts.get(id);
        if (host) control.rect = currentRect(host);
        continue;
      }
      const host = hosts.get(id);
      const frame = up === null ? form : hosts.get(up);
      if (!host || !frame || host.lifecycle !== "mounted" || frame.lifecycle !== "mounted")
        continue;
      let at: { left: number; top: number; width: number; height: number };
      let from: { left: number; top: number };
      try {
        at = host.measure();
        from = frame.measure();
      } catch {
        continue;
      }
      if (at.width <= 0 && at.height <= 0) continue;
      control.rect = {
        x: Math.round(at.left - from.left),
        y: Math.round(at.top - from.top),
        width: Math.max(1, Math.round(at.width)),
        height: Math.max(1, Math.round(at.height)),
      };
    }
  }
  return {
    controls,
    form,
    attach(next, options) {
      window = next;
      if (next instanceof Form) next.formSurface(form);
      next
        .flexCol()
        .fill()
        .background(
          options?.seeThrough
            ? (colorOf(doc.form.backColor) ?? transparentColor())
            : formPaint(doc.form.backColor),
        )
        .foreground(fg())
        .child(content);
    },
    detach() {
      window?.remove(content);
      window = null;
    },
    setRect(id, rect) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control) return;
      control.rect = rect;
      const flow = parentFlow(id);
      // In a Row/Column only the size can change; the flow places it.
      if (host && flow) {
        flowHost(host, rect, liveModes(control));
        adoptFlow(id);
      } else if (host)
        // Its anchors keep it there from now on, in its frame as it is now.
        placedHost(host, placementOf(control, rect, frameSizeNow(id)), liveModes(control));
    },
    setFlow(id) {
      const control = controls.get(id);
      const layer = layers.get(id);
      const direction = control
        ? (controlShape(control.spec.type).flow ??
          flowDirection({ flow: control.instance.get("flow") }))
        : undefined;
      if (!control || !layer || !direction) return;
      const flow = flowOf(direction, {
        gridColumns: control.instance.get("gridColumns"),
        gridRowSizes: control.instance.get("gridRowSizes"),
        gap: control.instance.get("gap"),
        padding: control.instance.get("padding"),
        justify: control.instance.get("justify"),
        items: control.instance.get("items"),
      });
      flows.set(id, flow);
      applyFlow(layer, flow);
      for (const [childId, child] of controls) {
        if ((parents.get(childId) ?? null) !== id || slotIn(childId) !== null) continue;
        const host = hosts.get(childId);
        if (host) flowHost(host, child.rect, liveModes(child));
      }
      adoptFlow();
    },
    setSizing(id) {
      const control = controls.get(id);
      const host = hosts.get(id);
      if (!control || !host) return;
      if (parentFlow(id)) flowHost(host, control.rect, liveModes(control));
      // A Fill axis stretches from where the control is now, keeping the
      // margins it has in its container at this size.
      else
        placedHost(
          host,
          placementOf(control, currentRect(host), frameSizeNow(id)),
          liveModes(control),
        );
      adoptFlow(id);
    },
    syncFlow(id) {
      adoptFlow(id);
    },
    parentOf(id) {
      return parents.get(id) ?? null;
    },

    addControl(control, parent, slot) {
      const { spec } = control;
      if (slot !== undefined) slotGiven.set(spec.id, slot);
      else slotGiven.delete(spec.id);
      controls.set(spec.id, control);
      parents.set(spec.id, parent);
      const flow = flowOfControl({ ...spec, props: { ...spec.props, ...liveFlowProps(control) } });
      if (flow) flows.set(spec.id, flow);
      // Placed at its rectangle in its frame as it is now.
      const host = hostFor(control, ++front, frameSizeNow(spec.id));
      frameOf(spec.id).child(host);
      if (parentFlow(spec.id)) adoptFlow(spec.id);
    },
    removeControl(id) {
      const control = controls.get(id);
      if (!control) return null;
      const host = hosts.get(id);
      // The widget is the code's control: it leaves this form alive.
      if (host) frameOf(id).remove(host);
      controls.delete(id);
      hosts.delete(id);
      layers.delete(id);
      flows.delete(id);
      parents.delete(id);
      zs.delete(id);
      return control;
    },
    setZ(id, position) {
      const z = position === 0 ? ++front : --back;
      if (hosts.has(id)) zs.set(id, z);
      hosts.get(id)?.z(z);
    },
    setFormSize(width, height) {
      formSize = { width, height };
      form.w(width).h(height);
      // A window's body follows; a full-desktop host sets the size itself.
      if (window instanceof Window) window.setBodySize(width, height);
    },
    onFormResize(fn) {
      formResized.push(fn);
    },
    dispose() {
      window?.remove(content);
      window = null;
      for (const control of controls.values()) control.instance.dispose();
      content.dispose();
    },
  };
}
