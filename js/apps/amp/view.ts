// view.ts — Amp's toolkit chrome. Four window bodies:
//   • Controls (lead): the Winamp-style display grid (time readout + now-playing
//     marquee host + volume/panel-toggle row), the seek-bar host, and the
//     transport row (prev/play/pause/stop/next/eject + shuffle/repeat/cat).
//   • Viz / Playlist / Sequencer: each is a single `.hostEl()` box handed to the
//     DOM driver (amp-window.ts), which owns the canvas / list / two-pane DOM.
// Zero app body CSS: fluent widget styles + token colors; the driver adopts the
// surface + keyframe sheets. Play/pause visibility, toggle-active state, and the
// time/state readout are all driven by store signals — no imperative UI poking.

import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { computed, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import {
  Window,
  Box,
  Label,
  Icon,
  ToolButton,
  Slider,
  Spacer,
  accent,
  fg,
  type Widget,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { AmpStore, PanelId } from "./store.ts";
import type { AmpDriver } from "./amp-window.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface ControlsCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onPrev: () => void;
  onNext: () => void;
  onEject: () => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleCat: () => void;
  onToggleMute: () => void;
  onVolume: (v: number) => void;
  onToggleTime: () => void;
  onTogglePanel: (id: PanelId) => void;
}

export interface ControlsOpts {
  store: AmpStore;
  driver: AmpDriver;
  cb: ControlsCallbacks;
}

export interface ViewHandle {
  root: Widget;
}

// Active-state attribute for yore-tool-button (the adopted toolbar face paints the
// wash from [data-active="true"]).
function activeAttr(on: ReadSignal<boolean>): ReadSignal<string | null> {
  return computed(() => (on.get() ? "true" : null));
}

export function buildControlsView(chrome: WindowChrome, opts: ControlsOpts): ViewHandle {
  return mountView(chrome, (cx) => controlsView(cx, opts));
}

function controlsView(cx: ViewCx, opts: ControlsOpts): ViewHandle {
  const { store, driver, cb } = opts;

  // ── display grid ──────────────────────────────────────────────────────────
  const timeCur = new Label()
    .bindText(store.timeCur)
    .font('"Bitcount Single Ink", "VT323", monospace')
    .size(20)
    .lineHeight(1)
    .letterSpacing(0.04)
    .color(accent(1))
    .cursor("pointer")
    .tooltip("Toggle remaining / elapsed")
    .onClick(() => cb.onToggleTime());

  const stateIcon = (state: string, name: string): Widget =>
    new Icon(name)
      .w(12)
      .h(12)
      .color(accent(0.9))
      .bindVisible(computed(() => store.displayState.get() === state));
  const stateBox = new Box()
    .flexRow()
    .items("center")
    .child(stateIcon("playing", "play"))
    .child(stateIcon("paused", "pause"))
    .child(stateIcon("stopped", "stop"));
  const timeTot = new Label()
    .bindText(store.timeTot)
    .font('"VT323", monospace')
    .size(12)
    .color(fg(0.55))
    .letterSpacing(0.05);
  const metaRow = new Box().flexRow().items("center").gap(4).child(stateBox).child(timeTot);

  const timeBox = new Box()
    .flexCol()
    .justify("center")
    .items("end")
    .minW(88)
    .padX(10)
    .padY(5)
    .border(accent(0.4))
    .bg(accent(0.06))
    .child(timeCur)
    .child(metaRow);

  // Now-playing marquee — irreducibly imperative; the driver fills this host.
  const nowPlayingHost = new Box().grow().minW(0);
  const trackBox = new Box()
    .flexRow()
    .items("center")
    .padX(5)
    .padY(5)
    .minW(0)
    .grow()
    .border(accent(0.4))
    .bg(accent(0.06))
    .child(nowPlayingHost);

  const muteIcon = (name: string, muted: boolean): Widget =>
    new Icon(name)
      .w(12)
      .h(12)
      .bindVisible(computed(() => store.muted.get() === muted));
  // The volume row (mute + VZ/PL/SQ) uses the classic .yore-mini-btn metrics —
  // the full ToolButton face (14px / 3px 10px / minW 28) overflows the lead
  // window's fixed width and clips the SQ button.
  const miniBtn = (b: ToolButton): ToolButton =>
    b.size(11).letterSpacing(0.05).padX(6).padY(2).minW(0).lineHeight(1).bg("var(--bg-window)");

  const muteBtn = miniBtn(new ToolButton())
    .tooltip("Mute")
    .bindAttr("data-active", activeAttr(store.muted))
    .child(muteIcon("volume", false))
    .child(muteIcon("volume-x", true))
    .onClick(() => cb.onToggleMute());

  const volSlider = new Slider({ min: 0, max: 100 })
    .w(100)
    .tooltip("Volume")
    .bindValue(computed(() => Math.round(store.volume.get() * 100)))
    .onInput((v) => cb.onVolume(v / 100));

  const panelToggle = (id: PanelId, label: string, tip: string): Widget =>
    miniBtn(new ToolButton(label))
      .tooltip(tip)
      // classic .yore-mini-btn--toggle: dim when the panel is closed
      .bindStyle(
        "opacity",
        computed(() => (store.panelOpen[id].get() ? "1" : "0.55")),
      )
      .bindAttr("data-active", activeAttr(store.panelOpen[id]))
      .onClick(() => cb.onTogglePanel(id));

  const volRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .minW(0)
    .child(muteBtn)
    .child(volSlider)
    .child(new Spacer())
    .child(panelToggle("viz", "VZ", "Toggle Visualizer"))
    .child(panelToggle("playlist", "PL", "Toggle Playlist"))
    .child(panelToggle("sequencer", "SQ", "Toggle Sequencer"));

  // .grow() so the display panels absorb any body height beyond the rows'
  // natural size — the transport row then rests at the bottom with the
  // body's own 6px padding instead of a dead gap below it.
  const rightCol = new Box().flexCol().grow().minW(0).gap(3).child(trackBox).child(volRow);
  const displayGrid = new Box()
    .flexRow()
    .items("stretch")
    .gap(6)
    .grow()
    .minH(0)
    .child(timeBox)
    .child(rightCol);

  // ── seek bar (driver-filled host) ─────────────────────────────────────────
  const seekHost = new Box().w("100%");

  // ── transport row ─────────────────────────────────────────────────────────
  // Icon child, NOT ToolButton.icon(): the `icon` attribute mode maps to the
  // borderless .yore-toolbar-btn--icon face — the classic .amp-btn transport was
  // bordered, same as the mute/VZ/PL/SQ buttons above.
  const iconBtn = (icon: string, tip: string, onClick: () => void): ToolButton =>
    new ToolButton().child(new Icon(icon)).tooltip(tip).minW(32).onClick(onClick);

  const playBtn = iconBtn("play-solid", "Play", () => cb.onPlay()).bindVisible(
    computed(() => !store.playing.get()),
  );
  const pauseBtn = iconBtn("pause", "Pause", () => cb.onPause()).bindVisible(store.playing);

  const shuffleBtn = new ToolButton()
    .child(new Icon("shuffle"))
    .minW(32)
    .bindAttr("data-active", activeAttr(store.shuffle))
    .bindAttr(
      "title",
      computed(() => "Shuffle: " + (store.shuffle.get() ? "on" : "off")),
    )
    .onClick(() => cb.onToggleShuffle());

  const repeatOne = new Label()
    .text("1")
    .size(9)
    .color(fg(0.95))
    .bindVisible(computed(() => store.repeatMode.get() === "one"));
  const repeatBtn = new ToolButton()
    .child(new Icon("repeat"))
    .minW(32)
    .child(repeatOne)
    .bindAttr("data-active", activeAttr(computed(() => store.repeatMode.get() !== "off")))
    .bindAttr(
      "title",
      computed(() => "Repeat: " + store.repeatMode.get()),
    )
    .onClick(() => cb.onCycleRepeat());

  const catBtn = new ToolButton()
    .child(new Icon("cat-pixel"))
    .minW(32)
    .tooltip("Cat Mode")
    .bindAttr("data-active", activeAttr(store.isCatMode))
    .bindAttr(
      "disabled",
      computed(() => (store.audioMode.get() ? "" : null)),
    )
    .onClick(() => cb.onToggleCat());

  const transport = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .child(iconBtn("prev", "Previous", () => cb.onPrev()))
    .child(playBtn)
    .child(pauseBtn)
    .child(iconBtn("stop", "Stop", () => cb.onStop()))
    .child(iconBtn("next", "Next", () => cb.onNext()))
    .child(new Box().w(10))
    .child(iconBtn("eject", "Open File…", () => cb.onEject()))
    .child(new Spacer())
    .child(shuffleBtn)
    .child(repeatBtn)
    .child(catBtn);

  const root = new Window(cx.chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .gap(4)
    .padX(6)
    .padY(6)
    .bg("var(--bg-window)")
    .child(displayGrid)
    .child(seekHost)
    .child(transport);

  // Hand the imperative hosts to the driver (runs synchronously in this owner).
  nowPlayingHost.hostEl((el) => driver.attachNowPlaying(el));
  seekHost.hostEl((el) => driver.attachSeek(el));

  return { root };
}

// ── single-host companion windows ────────────────────────────────────────────
function hostWindow(chrome: WindowChrome, attach: (el: Host) => void): ViewHandle {
  return mountView(chrome, (cx) => {
    const host = new Box().grow().fill().minW(0).minH(0).relative();
    const root = new Window(cx.chrome).flexCol().fill().bg("var(--bg-window)").child(host);
    host.hostEl(attach);
    return { root };
  });
}

export function buildVizView(chrome: WindowChrome, driver: AmpDriver): ViewHandle {
  return hostWindow(chrome, (el) => driver.attachViz(el));
}
export function buildPlaylistView(chrome: WindowChrome, driver: AmpDriver): ViewHandle {
  return hostWindow(chrome, (el) => driver.attachPlaylist(el));
}
export function buildSequencerView(chrome: WindowChrome, driver: AmpDriver): ViewHandle {
  return hostWindow(chrome, (el) => driver.attachSequencer(el));
}
