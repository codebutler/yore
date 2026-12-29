// Cam body view — the toolkit window for the webcam window: the toolbar slot
// (filter picker + snapshot commands + a DETAIL slider item) over the camera
// stage and a statusbar.
// The stage is one picture Canvas, its backing fixed at Cam's output size,
// under the "NO SIGNAL" overlay. Zero app CSS and zero native-node handoffs.

import {
  Box,
  Button,
  Canvas,
  Command,
  Menu,
  ToolbarItem,
  Slider,
  StatusBar,
  accentColor as accent,
  hexColor as hex,
  windowColor as bgWindow,
  px,
  signal,
  type Window,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { DEFAULT_FILTER_ID, FILTERS, OUTPUT_HEIGHT, OUTPUT_WIDTH } from "./filters.ts";

export interface CamViewOpts {
  /** The camera's filter state, read when the filter menu opens. */
  filterIndex: () => number;
  noBackground: () => boolean;
  onFilterSelect: (index: number) => unknown;
  onNoBackgroundToggle: () => unknown;
  onSnapshot: () => unknown;
  onDetail: (value: number) => void;
  /** The user turns the camera on, where a link left it off. */
  onStart: () => unknown;
}

export interface CamViewHandle {
  root: Window;
  output: Canvas;
  setStatus(msg: string): void;
  setFilterLabel(label: string): void;
  /** Show/relabel the "NO SIGNAL"-style overlay; `null` hides it — mirrors
   *  the classic driver's `overlay.style.display` + `overlayMsg.textContent`
   *  toggle, now pure toolkit window. */
  setOverlay(msg: string | null): void;
  /** Shows or hides the button that turns the camera on. */
  setOffer(on: boolean): void;
}

function camView(cx: ViewCx, opts: CamViewOpts): CamViewHandle {
  // The filter picker is a submenu command: its button shows the current
  // filter's name (the command's label follows it) and opens the radio rows
  // plus the No Background check, built as the menu opens.
  const filterMenu = new Menu("Filter").onOpen(() => {
    const rows = FILTERS.map((f, i) =>
      new Menu(f.label)
        .indicator("radio")
        .checked(i === opts.filterIndex())
        .onClick(() => opts.onFilterSelect(i)),
    );
    rows.push(new Menu().separator());
    rows.push(
      new Menu("No Background")
        .indicator("check")
        .checked(opts.noBackground())
        .onClick(() => opts.onNoBackgroundToggle()),
    );
    filterMenu.replaceItems(rows);
  });
  const filterCommand = new Command(
    "cam.filter",
    FILTERS.find((f) => f.id === DEFAULT_FILTER_ID)?.label ?? "",
  )
    .group("Camera")
    .tooltip("Filter")
    .submenu(filterMenu);
  const snapshotCommand = new Command("cam.snapshot", "SNAP")
    .group("Camera")
    .tooltip("Save snapshot to Desktop")
    .shortcut("space")
    .onRun(() => {
      return opts.onSnapshot();
    });
  cx.window.addCommand(filterCommand);
  cx.window.addCommand(snapshotCommand);
  cx.window.titleCommands([]);

  const detailSlider = new Slider({ min: 40, max: 160, step: 4 })
    .value(96)
    .w(80)
    .onInput((v) => {
      opts.onDetail(v);
    });
  const detail = new Box()
    .flexRow()
    .gap(6)
    .foreground(accent(0.85))
    .size(13)
    .letterSpacing(0.04)
    .child(new Text().text("DETAIL"));
  detail.child(detailSlider);

  cx.window.addToolbarItem(new ToolbarItem("cam.detail", "Detail").content(detail));
  cx.window.toolbar(["cam.filter", "cam.snapshot", "flexible-space", "cam.detail"], { id: "main" });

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

  // Cam opened by a link: the camera is off until the user turns it on.
  const offered = signal(false);
  const offer = new Box()
    .absolute()
    .inset(0)
    .z(2)
    .flexRow()
    .items("center")
    .justify("center")
    .background(hex("#000"))
    .bindVisible(offered)
    .child(new Button("Turn On Camera").onClick(() => opts.onStart()));

  // The filtered picture: a fixed backing every filter is fitted into, scaled
  // to the stage (contain). grow so the window resize flows into it.
  const output = new Canvas()
    .absolute()
    .inset()
    .wFull()
    .hFull()
    .backing(OUTPUT_WIDTH, OUTPUT_HEIGHT)
    .objectFit("contain")
    .background(hex("#000"))
    .imageRendering("auto");
  const host = new Box()
    .grow()
    .relative()
    .clip()
    .background(hex("#000"))
    .minH(0)
    .child(output)
    .child(overlay)
    .child(offer);

  const status = new Text().text("—");
  const statusbar = new StatusBar().child(status);

  const root = cx.window;
  root.flexCol().boxBorder().fill().background(bgWindow()).child(host).child(statusbar);

  return {
    root,
    output,
    setStatus: (msg) => status.text(msg),
    setFilterLabel: (label) => void filterCommand.label(label),
    setOverlay: (msg) => {
      if (msg === null) {
        overlayShown.set(false);
        return;
      }
      overlayMsg.set(msg);
      overlayShown.set(true);
    },
    setOffer: (on) => {
      offered.set(on);
    },
  };
}

export function buildCamView(window: Window, opts: CamViewOpts): CamViewHandle {
  return mountView(window, (cx) => camView(cx, opts)).handle;
}
