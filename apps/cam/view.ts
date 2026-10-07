// Cam body view — the toolkit window for the webcam window: a Toolbar (filter
// picker + SNAP + a DETAIL slider) over a retained camera stage and statusbar.
// The stage composes output/sampler Canvas widgets, a renderer-owned
// CameraSource, and the "NO SIGNAL" overlay. The driver receives only those
// semantic capabilities. Zero app CSS and zero native-node handoffs.

import {
  Box,
  Glyph,
  Canvas,
  CameraSource,
  Toolbar,
  Spacer,
  Slider,
  StatusBar,
  accentColor as accent,
  hexColor as hex,
  windowColor as bgWindow,
  px,
  signal,
  type Window,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";

export interface CamViewOpts {
  /** The filter button was clicked — open the filter menu anchored at these
   *  toolbar-button bounds. */
  onFilterClick: (bounds: { left: number; bottom: number }) => void;
  onSnapshot: () => void;
  onDetail: (value: number) => void;
}

export interface CamViewHandle {
  root: Window;
  output: Canvas;
  sampler: Canvas;
  camera: CameraSource;
  setStatus(msg: string): void;
  setFilterLabel(label: string): void;
  /** Show/relabel the "NO SIGNAL"-style overlay; `null` hides it — mirrors
   *  the classic driver's `overlay.style.display` + `overlayMsg.textContent`
   *  toggle, now pure toolkit window. */
  setOverlay(msg: string | null): void;
}

function camView(cx: ViewCx, opts: CamViewOpts): CamViewHandle {
  // The filter picker reads as a menu-button: a label + a ▾ chevron pushed to
  // the right (space-between), so it's clear the button opens the filter menu.
  const filterLabel = new Text().text("ASCII");
  const filterBtn = new Button()
    .look("tool")
    .minW(100)
    .justify("between")
    .gap(6)
    .tooltip("Filter")
    .child(filterLabel)
    // The original host-painted glyph occupied a 14×15.25 line box. Preserve
    // that cross-axis metric so this icon-bearing button keeps the toolbar at
    // main's exact height instead of pulling the whole video/status layout up.
    .child(
      new Glyph("px-chevron-down", { box: 14, icon: 14 })
        .relative()
        .top(-1)
        .h(15.25)
        .foreground(accent(0.7)),
    )
    .onClick((e) => opts.onFilterClick({ left: e.bounds.left, bottom: e.bounds.bottom }));

  const snapBtn = new Button("SNAP")
    .look("tool")
    .tooltip("Save snapshot to Desktop")
    .onClick(() => opts.onSnapshot());

  const detailSlider = new Slider({ min: 40, max: 160, step: 4 })
    .value(96)
    .w(80)
    .onInput((v) => opts.onDetail(v));
  const detail = new Box()
    .flexRow()
    .gap(6)
    .foreground(accent(0.85))
    .size(13)
    .letterSpacing(0.04)
    .child(new Text().text("DETAIL"));
  detail.child(detailSlider);

  const toolbar = new Toolbar()
    .borderBottom(accent(0.4))
    .child(filterBtn)
    .child(snapBtn)
    .child(new Spacer())
    .child(detail);

  // The "NO SIGNAL"-style overlay — pure window (was cam-window.ts's raw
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
    .background(hex("#000"))
    .repeatingLinearGradient(0, [
      { color: hex("#111"), position: px(0) },
      { color: hex("#111"), position: px(2) },
      { color: hex("#1a1a1a"), position: px(2) },
      { color: hex("#1a1a1a"), position: px(4) },
    ])
    .foreground(hex("#888"))
    .weight(700)
    .size(14)
    .mono()
    .letterSpacing(0.15)
    .noPointer()
    .bindVisible(overlayShown)
    .child(new Text().bindText(overlayMsg));

  // The live-video host: relative + black, filled by the driver. grow so the
  // window resize flows into it (toolbar/status are flexNone).
  const output = new Canvas()
    .absolute()
    .inset()
    .wFull()
    .hFull()
    .objectFit("contain")
    .background(hex("#000"))
    .imageRendering("auto");
  const sampler = new Canvas().absolute().top(0).left(0).w(1).h(1).opacity(0).noPointer();
  // Cam shows its filtered output, not the camera's own picture: the source
  // stays in the tree (it must be mounted to run) but out of sight.
  const camera = new CameraSource().absolute().inset().opacity(0).noPointer();
  const host = new Box()
    .grow()
    .relative()
    .clip()
    .background(hex("#000"))
    .minH(0)
    .child(output)
    .child(sampler)
    .child(camera)
    .child(overlay);

  const status = new Text().text("—");
  const statusbar = new StatusBar().child(status);

  const root = cx.window;
  root
    .flexCol()
    .boxBorder()
    .fill()
    .background(bgWindow())
    .child(toolbar)
    .child(host)
    .child(statusbar);

  return {
    root,
    output,
    sampler,
    camera,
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

export function buildCamView(window: Window, opts: CamViewOpts): CamViewHandle {
  return mountView(window, (cx) => camView(cx, opts));
}
