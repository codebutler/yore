// Display control panel — window effects (Compiz-era html-in-canvas extras)
// and snap-to-grid. Effect toggles need permanent canvas hosts; when the
// browser lacks drawElementImage the checkboxes stay disabled with a short
// explanation. Snap-to-grid is always available (plain DOM drag math).

import {
  Window,
  Label,
  Checkbox,
  Fieldset,
  Legend,
  signal,
  computed,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { hostsEnabled } from "../../html-canvas.ts";
import { fxEnabled, setFxEnabled, type FxName } from "../../window-effects/prefs.ts";
import { snapEnabled, setSnapEnabled } from "../../window-snap-prefs.ts";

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

function displayView(cx: ViewCx): { root: Window } & Omit<DisplayView, "dispose"> {
  // hostsEnabled() is fixed for the page lifetime (flag + nested-canvas
  // probe at first paint). Snap + fx prefs can change from the console or
  // another tab — refresh() re-reads them.
  const canFx = hostsEnabled();
  const fx = signal(FX_ROWS.map((r) => fxEnabled(r.id)));
  const snap = signal(snapEnabled());

  function refresh(): void {
    fx.set(FX_ROWS.map((r) => fxEnabled(r.id)));
    snap.set(snapEnabled());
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
    .title("Display")
    .gap(12)
    .padY(12)
    .padX(14)
    .size(16)
    .minW(420)
    .maxW(420)
    .color(fg(0.9))
    .child(effects)
    .child(placement);

  return { root, refresh };
}

export function buildDisplayView(chrome: WindowChrome): DisplayView {
  const { refresh, dispose } = mountView(chrome, (cx) => displayView(cx));
  return { refresh, dispose };
}
