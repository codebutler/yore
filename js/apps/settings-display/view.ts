// Appearance control panel — system accent color, window effects
// (Compiz-era html-in-canvas extras), and snap-to-grid. Effect toggles
// need permanent canvas hosts; when the browser lacks drawElementImage
// the checkboxes stay disabled with a short explanation. Snap-to-grid
// and accent are always available.

import {
  Window,
  Box,
  Label,
  Checkbox,
  Fieldset,
  Legend,
  FormRow,
  GhostButton,
  signal,
  computed,
  fg,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { hostsEnabled } from "../../html-canvas.ts";
import { fxEnabled, setFxEnabled, type FxName } from "../../window-effects/prefs.ts";
import { snapEnabled, setSnapEnabled } from "../../window-snap-prefs.ts";
import { ACCENT_SWATCHES, accentId, setAccent, type AccentId } from "../../accent-prefs.ts";

const FX_ROWS: ReadonlyArray<{ id: FxName; label: string }> = [
  { id: "wobbly", label: "Wobbly windows" },
  { id: "burn", label: "Burn on close" },
  { id: "genie", label: "Genie minimize" },
  { id: "cube", label: "Desktop cube" },
];

export interface DisplayView {
  refresh(): void;
  dispose(): void;
}

function accentPicker(current: Signal<AccentId>): Box {
  const row = new Box()
    .flexRow()
    .items("start")
    .gap(4)
    .padT(4)
    .padB(2)
    .attr("role", "radiogroup")
    .attr("aria-label", "Accent color");

  for (const opt of ACCENT_SWATCHES) {
    const on = computed(() => current.get() === opt.id);
    const ring = opt.id === "multicolor" ? "rgb(50 105 195)" : opt.swatch;
    // Outer GhostButton is the hit target + selected color ring (padding
    // around the fill). Inner Box is the color circle; selected paints a
    // thin white inset via border — StyleRefinement has no box-shadow.
    const swatch = new GhostButton()
      .w(28)
      .h(28)
      .p(3)
      .minW(0)
      .flexNone()
      .flexRow()
      .items("center")
      .justify("center")
      .boxBorder()
      .noBorder()
      .rounded("50%")
      .bg("transparent")
      .cursor("pointer")
      .tooltip(opt.label)
      .attr("aria-label", opt.label)
      .attr("role", "radio")
      .bindAttr(
        "aria-checked",
        computed(() => (on.get() ? "true" : "false")),
      )
      .hover((b) => b.bg("transparent"))
      .active((b) => b.bg("transparent"))
      .focusStyle((b) => b.outline(`2px solid ${ring}`).outlineOffset(1), {
        visible: true,
      })
      .selected(on, (s) => s.bg(opt.swatch))
      .onClick(() => {
        setAccent(opt.id);
        current.set(opt.id);
      })
      .child(
        new Box()
          .w(22)
          .h(22)
          .flexNone()
          .rounded("50%")
          .bg(opt.swatch)
          .boxBorder()
          .border("transparent")
          .selected(on, (s) => s.border("#fff")),
      );

    row.child(
      new Box()
        .flexCol()
        .items("center")
        .gap(4)
        .flexNone()
        .w(36)
        .minW(36)
        .child(swatch)
        .child(
          new Label()
            .size(11)
            .h(14)
            .lineHeight(1.2)
            .align("center")
            .whiteSpace("nowrap")
            .opacity(0.65)
            .bindText(computed(() => (on.get() ? opt.label : ""))),
        ),
    );
  }
  return row;
}

function displayView(cx: ViewCx): { root: Window } & Omit<DisplayView, "dispose"> {
  // hostsEnabled() is fixed for the page lifetime (flag + nested-canvas
  // probe at first paint). Snap + fx + accent prefs can change from the
  // console or another tab — refresh() re-reads them.
  const canFx = hostsEnabled();
  const fx = signal(FX_ROWS.map((r) => fxEnabled(r.id)));
  const snap = signal(snapEnabled());
  const accent = signal(accentId());

  function refresh(): void {
    fx.set(FX_ROWS.map((r) => fxEnabled(r.id)));
    snap.set(snapEnabled());
    accent.set(accentId());
  }

  const unsupportedNote = new Label()
    .size(14)
    .opacity(0.75)
    .lineHeight(1.35)
    .text(
      "Window effects need html-in-canvas (Canvas2D drawElementImage). " +
        "This browser doesn’t support it, so the options below are unavailable. " +
        "Chrome Canary with the CanvasDrawElement / Experimental Web Platform " +
        "features flag can enable them.",
    );

  const fxBoxes = FX_ROWS.map((row, i) =>
    new Checkbox(row.label)
      .disabled(!canFx)
      .bindChecked(computed(() => !!fx.get()[i]))
      .onChange((on) => {
        setFxEnabled(row.id, on);
        const next = fx.get().slice();
        next[i] = on;
        fx.set(next);
      }),
  );

  const theme = new Fieldset()
    .border(fg(0.35))
    .padT(6)
    .padX(12)
    .padB(10)
    .m(0)
    .flexCol()
    .gap(4)
    .child(new Legend().size(14).color(fg(0.7)).padY(0).padX(4).text("Theme"))
    .child(
      (() => {
        const colorRow = new FormRow("Color", accentPicker(accent), {
          labelWidth: 44,
          gap: 6,
          align: "start",
          labelAlign: "left",
        });
        colorRow.labelWidget.size(14).color(fg(0.85)).mT(8);
        return colorRow;
      })(),
    );

  const effects = new Fieldset()
    .border(fg(0.35))
    .padT(6)
    .padX(12)
    .padB(10)
    .m(0)
    .flexCol()
    .gap(8)
    .child(new Legend().size(14).color(fg(0.7)).padY(0).padX(4).text("Window effects"))
    .children(canFx ? [] : [unsupportedNote])
    .children(fxBoxes);

  const snapBox = new Checkbox("Snap windows to grid").bindChecked(snap).onChange((on) => {
    setSnapEnabled(on);
    snap.set(on);
  });

  const placement = new Fieldset()
    .border(fg(0.35))
    .padT(6)
    .padX(12)
    .padB(10)
    .m(0)
    .flexCol()
    .gap(8)
    .child(new Legend().size(14).color(fg(0.7)).padY(0).padX(4).text("Window placement"))
    .child(snapBox)
    .child(
      new Label()
        .size(14)
        .opacity(0.65)
        .lineHeight(1.3)
        .text("Align window edges to the desktop’s 10px cell grid while dragging and resizing."),
    );

  const root = new Window(cx.chrome)
    .title("Appearance")
    .gap(12)
    .padY(12)
    .padX(14)
    .size(16)
    .minW(480)
    .maxW(480)
    .color(fg(0.9))
    .child(theme)
    .child(effects)
    .child(placement);

  return { root, refresh };
}

export function buildDisplayView(chrome: WindowChrome): DisplayView {
  const { refresh, dispose } = mountView(chrome, (cx) => displayView(cx));
  return { refresh, dispose };
}
