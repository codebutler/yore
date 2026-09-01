// Cam body view — the toolkit chrome for the webcam window: a Toolbar (filter
// picker + SNAP + a DETAIL slider) over the `.cam-view` host and a yore-statusbar.
// The host is a Box carrying the "NO SIGNAL"-style overlay as a toolkit child
// (pure chrome, driven by `setOverlay`); the empty region beneath it is
// handed to cam-window.ts (the platform-backed driver) via `.hostEl()`, which
// fills it with the output <canvas> and hidden source <video> (#627 Phase 3
// §4 — the driver is DOM-free now, so it owns none of the overlay markup).
// Zero app CSS: fluent widget styles + token colors only.

import {
  Window,
  Box,
  Label,
  RGlyph,
  RLabel,
  RBox,
  Toolbar,
  ToolButton,
  Spacer,
  Slider,
  StatusBar,
  rAccent,
  signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

export interface CamViewOpts {
  /** The filter button was clicked — open the filter menu anchored at these
   *  toolbar-button bounds. */
  onFilterClick: (bounds: { left: number; bottom: number }) => void;
  onSnapshot: () => void;
  onDetail: (value: number) => void;
}

export interface CamViewHandle {
  root: Window;
  host: Box;
  setStatus(msg: string): void;
  setFilterLabel(label: string): void;
  /** Show/relabel the "NO SIGNAL"-style overlay; `null` hides it — mirrors
   *  the classic driver's `overlay.style.display` + `overlayMsg.textContent`
   *  toggle, now pure toolkit chrome. */
  setOverlay(msg: string | null): void;
}

export function buildCamView(chrome: WindowChrome, opts: CamViewOpts): CamViewHandle {
  // The filter picker reads as a menu-button: a label + a ▾ chevron pushed to
  // the right (space-between), so it's clear the button opens the filter menu.
  const filterLabel = new RLabel().text("ASCII");
  const filterBtn = new ToolButton()
    .minW(100)
    .justify("between")
    .gap(6)
    .tooltip("Filter")
    .child(filterLabel)
    // The original host-painted glyph occupied a 14×15.25 line box. Preserve
    // that cross-axis metric so this icon-bearing button keeps the toolbar at
    // main's exact height instead of pulling the whole video/status layout up.
    .child(
      new RGlyph("px-chevron-down", { box: 14, icon: 14 })
        .relative()
        .top(-1)
        .h(15.25)
        .color(rAccent(0.7)),
    )
    .onClick((e) => opts.onFilterClick({ left: e.bounds.left, bottom: e.bounds.bottom }));

  const snapBtn = new ToolButton("SNAP")
    .tooltip("Save snapshot to Desktop")
    .onClick(() => opts.onSnapshot());

  const detailSlider = new Slider({ min: 40, max: 160, step: 4 })
    .value(96)
    .w(80)
    .onInput((v) => opts.onDetail(v));
  const detail = new RBox()
    .flexRow()
    .gap(6)
    .color(rAccent(0.85))
    .size(13)
    .letterSpacing(0.04)
    .child(new RLabel().text("DETAIL"));
  detail.child(detailSlider);

  const toolbar = new Toolbar()
    .borderBottom(rAccent(0.4))
    .child(filterBtn)
    .child(snapBtn)
    .child(new Spacer())
    .child(detail);

  // The "NO SIGNAL"-style overlay — pure chrome (was cam-window.ts's raw
  // `overlay`/`overlayMsg` divs). `.z(1)` guarantees it paints above the
  // driver's canvas/video even though those attach to the host AFTER this
  // child (the driver appends via `.hostEl()`, which fires once buildCamView
  // has already returned this tree — DOM order alone can't be relied on).
  const overlayShown = signal(false);
  const overlayMsg = signal("NO SIGNAL");
  const overlay = new Box()
    .absolute()
    .inset(0)
    .z(1)
    .flexRow()
    .items("center")
    .justify("center")
    .bg("repeating-linear-gradient(0deg,#111 0 2px,#1a1a1a 2px 4px),#000")
    .color("#888")
    .weight(700)
    .size(14)
    .font("monospace")
    .letterSpacing(0.15)
    .noPointer()
    .bindVisible(overlayShown)
    .child(new Label().bindText(overlayMsg));

  // The live-video host: relative + black, filled by the driver. grow so the
  // window resize flows into it (toolbar/status are flexNone).
  const host = new Box().grow().relative().clip().bg("#000").minH(0).child(overlay);

  const status = new Label().text("—");
  const statusbar = new StatusBar().child(status);

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(toolbar)
    .child(host)
    .child(statusbar);

  return {
    root,
    host,
    setStatus: (msg) => status.text(msg),
    setFilterLabel: (label) => filterLabel.text(label),
    setOverlay: (msg) => {
      if (msg === null) {
        overlayShown.set(false);
        return;
      }
      overlayMsg.set(msg);
      overlayShown.set(true);
    },
  };
}
