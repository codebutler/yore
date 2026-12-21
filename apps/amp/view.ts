// view.ts — Amp's toolkit window. Four window bodies:
//   • Controls (lead): the Winamp-style display grid (time readout + now-playing
//     marquee + volume/panel-toggle row), the seek bar, and the
//     transport row (prev/play/pause/stop/next/eject + shuffle/repeat/cat).
//   • Viz / Playlist: retained Widget surfaces owned by the driver.
//   • Sequencer: direct Box/Canvas widget composition from sequencer.ts.
// Zero app body CSS: fluent widget styles + token colors; the driver adopts the
// cluster-window sheet. Play/pause visibility, toggle-active state, and the
// time/state readout are all driven by store signals — no imperative UI poking.

import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { computed } from "../../sdk/std/signal.ts";
import {
  Box,
  Icon,
  Slider,
  Spacer,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  type Window,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import type { AmpStore, PanelId } from "./store.ts";
import type { AmpDriver } from "./amp-window.ts";

export interface ControlsCallbacks {
  onPlay: () => unknown;
  onPause: () => unknown;
  onStop: () => unknown;
  onPrev: () => unknown;
  onNext: () => unknown;
  onEject: () => unknown;
  onToggleShuffle: () => unknown;
  onCycleRepeat: () => unknown;
  onToggleCat: () => unknown;
  onToggleMute: () => unknown;
  onVolume: (v: number) => void;
  onToggleTime: () => unknown;
  onTogglePanel: (id: PanelId) => unknown;
}

export interface ControlsOpts {
  store: AmpStore;
  driver: AmpDriver;
  cb: ControlsCallbacks;
}

export interface ViewHandle {
  root: Window;
}

export function buildControlsView(window: Window, opts: ControlsOpts): ViewHandle {
  return mountView(window, (cx) => controlsView(cx, opts)).handle;
}

function controlsView(cx: ViewCx, opts: ControlsOpts): ViewHandle {
  const { store, driver, cb } = opts;
  const mobile = isMobile();

  // ── display grid ──────────────────────────────────────────────────────────
  const timeCur = new Text()
    .bindText(store.timeCur)
    .displayFont()
    .size(20)
    .lineHeight(1)
    .letterSpacing(0.04)
    .foreground(accent(1))
    .cursor("pointer")
    .tooltip("Toggle remaining / elapsed")
    .onClick(() => cb.onToggleTime());

  const stateIcon = (state: string, name: string) =>
    new Icon(name)
      .w(12)
      .h(12)
      .foreground(accent(0.9))
      .bindVisible(computed(() => store.displayState.get() === state));
  const stateBox = new Box()
    .flexRow()
    .items("center")
    .child(stateIcon("playing", "play"))
    .child(stateIcon("paused", "pause"))
    .child(stateIcon("stopped", "stop"));
  const timeTot = new Text()
    .bindText(store.timeTot)
    .uiFont()
    .size(12)
    .foreground(accent(0.65))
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
    .background(accent(0.06))
    .child(timeCur)
    .child(metaRow);

  // Now-playing marquee — the driver fills this retained widget.
  const nowPlayingHost = new Box().grow().minW(0);
  const trackBox = new Box()
    .flexRow()
    .items("center")
    .padX(5)
    .padY(5)
    .minW(0)
    .grow()
    .border(accent(0.4))
    .background(accent(0.06))
    .child(nowPlayingHost);

  const muteIcon = (name: string, muted: boolean) =>
    new Icon(name)
      .w(12)
      .h(12)
      .bindVisible(computed(() => store.muted.get() === muted));
  // The volume row (mute + VZ/PL/SQ) uses the classic .yore-mini-btn metrics —
  // the full ToolButton face (14px / 3px 10px / minW 28) overflows the lead
  // window's fixed width and clips the SQ button.
  const miniBtn = (b: Button): Button =>
    mobile
      ? b
          .size(12)
          .letterSpacing(0.04)
          .padX(7)
          .padY(5)
          .minW(34)
          .minH(30)
          .lineHeight(1)
          .background(bgWindow())
      : b.size(11).letterSpacing(0.05).padX(6).padY(2).minW(0).lineHeight(1).background(bgWindow());

  const muteBtn = miniBtn(new Button().look("tool"))
    .tooltip("Mute")
    .bindPressed(store.muted)
    .child(muteIcon("volume", false))
    .child(muteIcon("volume-x", true))
    .onClick(() => cb.onToggleMute());

  const volSlider = new Slider({ min: 0, max: 100 })
    .w(mobile ? 76 : 100)
    .tooltip("Volume")
    .bindValue(computed(() => Math.round(store.volume.get() * 100)))
    .onInput((v) => {
      cb.onVolume(v / 100);
    });

  const panelToggle = (id: PanelId, label: string, tip: string) =>
    miniBtn(new Button(label).look("tool"))
      .tooltip(tip)
      // classic .yore-mini-btn--toggle: dim when the panel is closed
      .bindOpacity(computed(() => (store.panelOpen[id].get() ? 1 : 0.55)))
      .bindPressed(store.panelOpen[id])
      .onClick(() => cb.onTogglePanel(id));

  const volRow = new Box().flexRow().items("center").gap(4).minW(0).child(muteBtn);
  volRow.child(volSlider);
  volRow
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
  const transportBtnSize = mobile ? 38 : 32;
  const applyTransportTouch = (b: Button): Button =>
    mobile ? b.minW(transportBtnSize).minH(36).padX(6).padY(6) : b.minW(transportBtnSize);
  const iconBtn = (icon: string, tip: string, onClick: () => unknown): Button =>
    applyTransportTouch(
      new Button().look("tool").child(new Icon(icon)).tooltip(tip).onClick(onClick),
    );

  const playBtn = iconBtn("play-solid", "Play", () => cb.onPlay()).bindVisible(
    computed(() => !store.playing.get()),
  );
  const pauseBtn = iconBtn("pause", "Pause", () => cb.onPause()).bindVisible(store.playing);

  const shuffleBtn = applyTransportTouch(new Button().look("tool").child(new Icon("shuffle")))
    .bindPressed(store.shuffle)
    .bindTooltip(computed(() => "Shuffle: " + (store.shuffle.get() ? "on" : "off")))
    .onClick(() => cb.onToggleShuffle());

  const repeatOne = new Text()
    .text("1")
    .size(9)
    .foreground(fg(0.95))
    .bindVisible(computed(() => store.repeatMode.get() === "one"));
  const repeatBtn = applyTransportTouch(new Button().look("tool").child(new Icon("repeat")))
    .child(repeatOne)
    .bindPressed(computed(() => store.repeatMode.get() !== "off"))
    .bindTooltip(computed(() => "Repeat: " + store.repeatMode.get()))
    .onClick(() => cb.onCycleRepeat());

  const catBtn = applyTransportTouch(new Button().look("tool").child(new Icon("cat-pixel")))
    .tooltip("Cat Mode")
    .bindPressed(store.isCatMode)
    .bindEnabled(computed(() => !store.audioMode.get()))
    .onClick(() => cb.onToggleCat());

  const transport = new Box()
    .flexRow()
    .items("center")
    .gap(mobile ? 3 : 4)
    .child(iconBtn("prev", "Previous", () => cb.onPrev()))
    .child(playBtn)
    .child(pauseBtn)
    .child(iconBtn("stop", "Stop", () => cb.onStop()))
    .child(iconBtn("next", "Next", () => cb.onNext()))
    .child(new Box().w(mobile ? 4 : 10))
    .child(iconBtn("eject", "Open File…", () => cb.onEject()))
    .child(new Spacer())
    .child(shuffleBtn)
    .child(repeatBtn)
    .child(catBtn);

  const root = cx.window;
  root
    .flexCol()
    .boxBorder()
    .fill()
    .gap(4)
    .padX(6)
    .padY(6)
    .background(bgWindow())
    .child(displayGrid)
    .child(seekHost)
    .child(transport);

  driver.attachNowPlaying(nowPlayingHost);
  driver.attachSeek(seekHost);

  return { root };
}

// ── single-host companion windows ────────────────────────────────────────────
function hostWindow(window: Window, attach: (host: Box) => void): ViewHandle {
  return mountView(window, (cx) => {
    const host = new Box().grow().fill().minW(0).minH(0).relative();
    const root = cx.window;
    root.flexCol().fill().background(bgWindow()).child(host);
    attach(host);
    return { root };
  }).handle;
}

export function buildVizView(window: Window, driver: AmpDriver): ViewHandle {
  return hostWindow(window, (host) => {
    driver.attachViz(host);
  });
}
export function buildPlaylistView(window: Window, driver: AmpDriver): ViewHandle {
  return hostWindow(window, (host) => {
    driver.attachPlaylist(host);
  });
}
export function buildSequencerView(window: Window, driver: AmpDriver): ViewHandle {
  return mountView(window, (cx) => {
    const host = new Box().grow().fill().minW(0).minH(0).relative();
    const root = cx.window;
    root.flexCol().fill().background(bgWindow()).child(host);
    driver.attachSequencer(host);
    return { root };
  }).handle;
}
