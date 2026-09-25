// Appearance control panel — system accent color, window effects
// (Compiz-era html-in-canvas extras), and snap-to-grid. Effect toggles
// need permanent canvas hosts; when the browser lacks drawElementImage
// the checkboxes stay disabled with a short explanation. Snap-to-grid
// and accent are always available.

import { signal, computed, type Signal } from "../../../sdk/std/signal.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import {
  Box,
  Label,
  Checkbox,
  Fieldset,
  Legend,
  FormRow,
  GhostButton,
  Select,
  foregroundColor as fg,
  rgbColor as rgb,
  transparentColor as transparent,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { hostsEnabled } from "../../../sdk/platform/compositor.ts";
import {
  closeEffect,
  fxEnabled,
  setCloseEffect,
  setFxEnabled,
  type CloseEffect,
  type FxName,
} from "../../../sdk/system/appearance/internal/window-effects.ts";
import { applyCyberFx } from "../../../shell/cyber-fx/index.ts";
import {
  snapEnabled,
  setSnapEnabled,
} from "../../../sdk/system/windows/internal/window-snap-prefs.ts";
import {
  ACCENT_SWATCHES,
  accentId,
  setAccent,
  type AccentId,
} from "../../../sdk/system/appearance/internal/accent-prefs.ts";

const FX_ROWS: ReadonlyArray<{ id: FxName; label: string }> = [
  { id: "wobbly", label: "Wobbly windows" },
  { id: "genie", label: "Genie minimize" },
];

// One choice, not a toggle: burn, dust and wipe are alternative looks for
// the same moment, so they share a dropdown; "Fade" is the plain close.
const CLOSE_OPTIONS: ReadonlyArray<{ value: CloseEffect; label: string }> = [
  { value: "fade", label: "Fade" },
  { value: "burn", label: "Burn" },
  { value: "dust", label: "Dust" },
  { value: "wipe", label: "Wipe" },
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
    .radioGroup()
    .ariaLabel("Accent color");

  for (const opt of ACCENT_SWATCHES) {
    const on = computed(() => current.get() === opt.id);
    const swatchColor = rgb(...opt.rgb);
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
      .rounded(999)
      .bg(transparent())
      .cursor("pointer")
      .tooltip(opt.label)
      .ariaLabel(opt.label)
      .radioControl()
      .bindCheckedState(on)
      .focusStyle((style) => style.outline(swatchColor, 2, 1))
      .selected(on, (style) => style.bg(swatchColor))
      .onClick(() => {
        setAccent(opt.id);
        current.set(opt.id);
      })
      .child(
        new Box()
          .w(22)
          .h(22)
          .flexNone()
          .rounded(999)
          .bg(swatchColor)
          .border(transparent())
          .selected(on, (style) => style.border(rgb(255, 255, 255))),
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
            .textAlign("center")
            .nowrap()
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
  const close = signal<string>(closeEffect());
  const snap = signal(snapEnabled());
  const accent = signal(accentId());
  const cyber = signal(fxEnabled("cyber"));
  const cyberSnd = signal(fxEnabled("cyberSounds"));

  function refresh(): void {
    fx.set(FX_ROWS.map((r) => fxEnabled(r.id)));
    close.set(closeEffect());
    cyber.set(fxEnabled("cyber"));
    cyberSnd.set(fxEnabled("cyberSounds"));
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

  const closeSelect = new Select(CLOSE_OPTIONS)
    .w(150)
    .disabled(!canFx)
    .bindValue(close)
    .onChange((raw) => {
      const style = CLOSE_OPTIONS.find((o) => o.value === raw)?.value ?? "fade";
      setCloseEffect(style);
      close.set(style);
    });
  const closeRow = new FormRow("On close", closeSelect, {
    labelWidth: "auto",
    gap: 10,
    labelAlign: "left",
  });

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
    .children(fxBoxes)
    .child(closeRow);

  // Not gated on canFx: the overlay, boot readout and sounds work in plain
  // DOM; the GL transitions no-op there like every other effect.
  const cyberBox = new Checkbox("Cyber FX (scanlines, boot readout, transitions)")
    .bindChecked(cyber)
    .onChange((on) => {
      setFxEnabled("cyber", on);
      cyber.set(on);
      close.set(closeEffect());
      applyCyberFx();
    });
  const cyberSoundBox = new Checkbox("UI sounds")
    .bindDisabled(computed(() => !cyber.get()))
    .bindChecked(cyberSnd)
    .onChange((on) => {
      setFxEnabled("cyberSounds", on);
      cyberSnd.set(on);
    });
  const cyberSet = new Fieldset()
    .border(fg(0.35))
    .padT(6)
    .padX(12)
    .padB(10)
    .m(0)
    .flexCol()
    .gap(8)
    .child(new Legend().size(14).color(fg(0.7)).padY(0).padX(4).text("Cyber FX"))
    .child(cyberBox)
    .child(cyberSoundBox);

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

  const root = cx.window;
  root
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
    .child(cyberSet)
    .child(placement);

  return { root, refresh };
}

export function buildDisplayView(window: Window): DisplayView {
  const { refresh, dispose } = mountView(window, (cx) => displayView(cx));
  return { refresh, dispose };
}
