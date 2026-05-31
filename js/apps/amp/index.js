// MIDI player window: file grid + transport UI + visualizer. All
// scheduling, instrument loading, and note dispatch lives inside the
// backend object that gets injected at init time.
//
// We hand the backend both the parsed MIDI (from @tonejs/midi, for tempo/
// duration metadata and progress display) and the raw .mid ArrayBuffer
// (which FluidSynth's internal SMF player consumes directly).
//
// Real pc-ui port: Amp is a multi-window CLUSTER (lead = Amp controls,
// subordinates = Viz, Playlist, Sequencer). defineApp is singleton-only,
// so each cluster window is built via mountWindow + render() into a
// per-window shadow root, declaratively via the pc-ui widget catalog
// (Container/Span/Button/Slider/Canvas/List) for the shells.
// The hot bits stay imperative:
//   - audio engine + transport (player object, MIDI/audio routing,
//     backend lifecycle, viz feedback canvas) untouched.
//   - viz canvas + sequencer canvas captured via ref callbacks.
//   - the playlist <ol> is built imperatively (volume-heavy DOM with
//     pointer-drag reorder), captured via a ref + cleared & re-stamped
//     by populatePlaylist().
// All cluster state (player, MIDI_FILES, backend handle, roots map…)
// lives in the create() factory's closure — no module-level mutable state.

import { Slider, Box, Label, Button, Canvas, VStack, Icon, styled } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { tooltip } from "../../tooltip.js";
import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";

// CHROME + keyframes rules that target light-DOM elements OUTSIDE every
// shadow root (a shadow-adopted sheet can't reach a sibling of its host):
//   - Per-subordinate cb-close re-enable so each Amp panel keeps an X
//     even though non-lead cluster members hide chrome by default.
//   - Mobile Viz top-border so the empty visualizer reads as its own
//     stacked section in the mobile cluster.
//   - @keyframes for the now-playing ticker and playlist-loading dot
//     animations — keyframe names resolve at document scope.
const AMP_CHROME_CSS = `
cb-window[group="amp"]:not([group-lead]) cb-close {
    display: block;
    width: 8px;
    height: 8px;
}
cb-window[group="amp"]:not([group-lead]) cb-close::before,
cb-window[group="amp"]:not([group-lead]) cb-close::after {
    width: 8px;
}
html.mobile cb-window[app="amp"][name="Viz"] {
    border-top-color: rgb(var(--c-accent) / 0.55) !important;
}
@keyframes amp-now-playing-ticker {
    from { transform: translateX(0); }
    to { transform: translateX(calc(-1 * var(--scroll-distance, 0px))); }
}
@keyframes amp-loading-pulse {
    0%, 100% { opacity: 0.25; }
    50% { opacity: 1; }
}
`;
injectGlobalCss(AMP_CHROME_CSS);

import {
  ensureAudio,
  getAudioCtx,
  getMasterGain,
  getAnalyserFFT,
  getAnalyserWave,
  getMasterVolume,
  setMasterVolume,
  isMuted,
  setMuted,
} from "../../audio.js";
import {
  showWindowGroup,
  hideWindowGroup,
  hideSingleWindow,
  showSingleWindow,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { createBackend } from "./backend.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { unmaximizeWindow } from "../../window-actions.js";
import {
  onLayout,
  setWindowGeom,
  seedWindowSize,
  reflowCluster,
  TOPIC_WINDOWS_CHANGED,
} from "../../window-manager/index.js";
import * as sequencer from "./sequencer.js";
import { storage } from "../../app-state.js";
import { list as vfsList, stat as vfsStat } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import {
  add as addTray,
  remove as removeTray,
  update as updateTray,
  setStyleVars as setTrayStyleVars,
} from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { openApp, toggleAppVisibility, quitApp } from "../../app-registry.js";
import { setMusic, clearMusic } from "../../activity.js";
import { SeekBar } from "../../lib/pc-ui-dom/widgets/seek-bar.js";
import { loadMidiFile, startPlaybackLoop } from "../../midi-playback.js";
import { initBackendMenu } from "./menu.js";

const SEC_PER_MS = 1 / 1000;
const secondsToMs = (s) => Math.round(s * 1000);

// Default cluster geometry. Declared on each cb-window's manifest so
// mountWindow's fallback (DEFAULT_WIDTH/HEIGHT) doesn't fire on the
// await — otherwise the subs ship with 600×420 inline styles before
// the onLayout pass runs, and seedWindowSize then no-ops because the
// width is already set, leaving the cluster at the wrong default size.
// All values are multiples of CELL (10) so snap is a no-op.
const PLAYER_W = 360;
const PLAYLIST_W = 320;
const CTRL_H = 130;
const VIZ_H = 150;
const SEQUENCER_H = 140;
const PLAYLIST_H = CTRL_H + VIZ_H;

const NOW_PLAYING_SEPARATOR = "   •   ";
const STEP_MS = 350;

// Cycle: wave (line) → circle (radial, corkscrew tunnel) → bars → wave …
const VIZ_CYCLE = ["wave", "circle", "bars"];

// Panel toggles in the main Amp controls (Winamp's EQ/PL pattern):
// each button shows/hides one of the cluster subordinates and lights up
// while that panel is open. Title strings match the mountWindow manifests.
const PANEL_TOGGLES = [
  { btnId: "amp-toggle-viz", title: "Viz" },
  { btnId: "amp-toggle-playlist", title: "Playlist" },
  { btnId: "amp-toggle-sequencer", title: "Sequencer" },
];

// Wave-mode feedback effect constants.
const VIZ_ZOOM = 1.04; // per-frame outward scale (1.0 = no movement)
const VIZ_FADE = 0.95; // per-frame alpha (closer to 1.0 = longer trails)
const VIZ_ROTATE = 0.012; // per-frame radians; corkscrews the trails

// ── Styled helpers (Phase 2: per-app className → inline style) ──────────
// AmpBody wraps Box with the panel body's flex column + padding shell.
// Subordinate panels (viz/playlist/sequencer) zero-out the padding +
// gap via per-call style overrides.
const AmpBody = styled(Box, {
  padding: 6,
  display: "flex",
  flexDirection: "column",
  gap: 4,
  minWidth: 0,
  height: "100%",
  boxSizing: "border-box",
  overflow: "hidden",
});

// Transport / Winamp action button. Used 9 times in the controls row;
// styled() owns its base look + hover/disabled/toggle states. Per-call
// state goes through data-active attribute (true = .is-active look).
const AmpBtn = styled(Button, {
  fontFamily: '"VT323", monospace',
  fontSize: 16,
  padding: "3px 8px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg) / 0.8)",
  cursor: "var(--cursor-pointer)",
  minWidth: 32,
  lineHeight: 1,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&:disabled, &:disabled:hover": {
    opacity: 0.35,
    background: "var(--bg-window)",
    cursor: "var(--cursor-not-allowed)",
  },
});

// Toggleable transport button (shuffle/repeat/cat). Dim until is-active,
// then fills with the accent tint. JS flips `data-active` to switch state.
const AmpToggleBtn = styled(AmpBtn, {
  opacity: 0.55,
  '&[data-active="1"]': {
    opacity: 1,
    background: "rgb(var(--c-accent) / 0.22)",
    borderColor: "rgb(var(--c-accent) / 0.7)",
    color: "rgb(var(--c-fg) / 0.95)",
  },
  // Repeat-one mode: overlay a small "1" badge so the px-repeat icon can
  // serve all three states (off / all / one). Only the badge appears/dis
  // appears between modes.
  position: "relative",
  '&[data-repeat-mode="one"]::after': {
    content: '"1"',
    position: "absolute",
    bottom: 1,
    right: 2,
    fontFamily: '"VT323", monospace',
    fontSize: 9,
    lineHeight: 1,
    color: "rgb(var(--c-fg) / 0.95)",
    pointerEvents: "none",
  },
});

// Small bordered mini-button — Winamp's VZ/PL/SQ/mute aesthetic. Base
// flips to active via data-active="1".
const MiniBtn = styled(Button, {
  fontFamily: '"VT323", monospace',
  fontSize: 11,
  letterSpacing: "0.05em",
  padding: "2px 6px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg) / 0.7)",
  cursor: "var(--cursor-pointer)",
  minWidth: 0,
  lineHeight: 1,
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
});

const MiniToggleBtn = styled(MiniBtn, {
  opacity: 0.55,
  '&[data-active="1"]': {
    opacity: 1,
    background: "rgb(var(--c-accent) / 0.18)",
    borderColor: "rgb(var(--c-accent) / 0.7)",
  },
});

// Volume-mute mini-button: same base as MiniBtn but a different "active"
// look (uses the warmer 0.25 tint).
const MiniMuteBtn = styled(MiniBtn, {
  '&[data-active="1"]': {
    opacity: 1,
    background: "rgb(var(--c-accent) / 0.25)",
    borderColor: "rgb(var(--c-accent) / 0.7)",
    color: "rgb(var(--c-fg) / 0.95)",
  },
});

// Display panel with accent-tinted background + border. Used twice (time
// + track display); the time variant adds column-flex + min-width.
const DisplayPanel = styled(Box, {
  display: "flex",
  gap: 4,
  padding: "5px 5px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "rgb(var(--c-accent) / 0.06)",
  minWidth: 0,
  boxSizing: "border-box",
});

// Flex spacer between transport-button groups — pushes adjacent groups
// apart while still allowing the row to shrink.
const Spacer = styled(Box, {
  flex: "1 1 12px",
  minWidth: 12,
});
const SpacerSm = styled(Box, {
  flex: "0 0 10px",
  minWidth: 10,
});

// ── Inline-style snippets used by imperative DOM (playlist rows,
//    sequencer rows, now-playing ticker) ───────────────────────────────
// These are applied via Object.assign(el.style, …) instead of class
// names, so they live in JS where the per-row stamping happens.
const PLAYLIST_ITEM_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  padding: "3px 8px",
  cursor: "var(--cursor-pointer)",
  color: "rgb(var(--c-fg) / 0.75)",
  borderBottom: "1px dashed rgb(var(--c-accent) / 0.15)",
};
const PLAYLIST_NUM_STYLE = {
  color: "rgb(var(--c-fg) / 0.45)",
  minWidth: "22px",
  textAlign: "right",
};
const PLAYLIST_TITLE_STYLE = {
  flex: "1 1 auto",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const PLAYLIST_STATUS_STYLE = {
  flex: "0 0 auto",
  minWidth: "12px",
  textAlign: "right",
  color: "rgb(var(--c-fg) / 0.55)",
  fontSize: "12px",
};

// Apply the playlist row's base look, then layer state-specific styles
// based on which of (hover, current, loading, dragging) is requested.
// State flags are tracked via dataset.* so we can re-derive on each
// state change without losing the others.
function applyPlaylistItemState(el) {
  const isCurrent = el.dataset.current === "1";
  const isDragging = el.dataset.dragging === "1";
  if (isDragging) {
    el.style.pointerEvents = "none";
    el.style.background = "rgb(var(--c-accent) / 0.28)";
    el.style.outline = "1px solid rgb(var(--c-accent) / 0.7)";
    el.style.outlineOffset = "-1px";
    el.style.color = "rgb(var(--c-fg) / 0.75)";
  } else if (isCurrent) {
    el.style.pointerEvents = "";
    el.style.background = "rgb(var(--c-accent) / 0.18)";
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.color = "rgb(var(--c-fg) / 1)";
  } else {
    el.style.pointerEvents = "";
    el.style.background = "";
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.color = "rgb(var(--c-fg) / 0.75)";
  }
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

// menu.js (the MIDI backend context menu) needs a synchronous handle
// to the active Amp instance for isAudioMode() and an async hop for
// swapBackend(). Track the last create() instance here. Reset on
// onQuit. There's only ever one Amp process at a time, so this is a
// legitimate cross-app registry-style indirection (not mutable state
// the user owns) — it tracks the registry's current process.
let _activeInstance = null;

export function create() {
  // ── Per-cluster state. Replaces every module-level let/const that
  // used to hold cross-window state (player, MIDI_FILES, backend, roots,
  // trackSeek, lastTrayPlaying, progressLoop, trayEqBuf, vizBuffer…).
  const ctx = {
    // Audio engine plumbing. Lazy-init on first ensureBackendInit().
    backend: null,
    backendInitPromise: null,

    // Playlist data, populated from VFS at first launch.
    MIDI_FILES: [],

    // Track-progress scrubber, captured on first body-render.
    trackSeek: null,

    // Per-window content roots (shadow roots), captured by each setup
    // callback. byId() walks these to resolve amp-* ids regardless of
    // which window they live in.
    roots: {
      controls: null,
      viz: null,
      playlist: null,
      sequencer: null,
    },

    // Imperative element refs captured by ref callbacks.
    vizCanvas: null,
    seqRoot: null,
    playlistList: null,

    // Player state. Bag of fields shared across the cluster — closure-
    // captured so it isn't module-level mutable state.
    player: {
      midi: null,
      // Set when Amp is playing an OS-dragged audio file (kind='audio')
      // instead of a MIDI track. The transport functions branch on whether
      // this is non-null — MIDI flow uses the backend + player.midi; audio
      // flow drives this HTMLAudioElement directly.
      audioEl: null,
      currentItem: null,
      playing: false,
      vizMode: "wave",
      rafId: null,
      vizSized: false,
      shuffle: storage.getBool("cb-shuffle"),
      repeatMode: storage.get("cb-repeat", "off"), // 'off' | 'all' | 'one'
      showRemaining: storage.getBool("cb-show-remaining"),
      loadingFile: null,
    },

    // rAF / playback handles.
    progressLoop: null,
    vizBuffer: null,
    barPeaks: null,
    barPeakVel: null,
    barPeakHold: null,
    trayEqDecay: [0, 0, 0],
    trayEqBuf: null,
    lastTrayPlaying: null,

    _mounted: false,
  };

  // ── Tiny helpers bound to this cluster's roots ──────────────────────
  function byId(id) {
    for (const r of [
      ctx.roots.controls,
      ctx.roots.viz,
      ctx.roots.playlist,
      ctx.roots.sequencer,
    ]) {
      if (!r) continue;
      const el = r.getElementById(id);
      if (el) return /** @type {HTMLElement} */ (el);
    }
    return null;
  }

  const isAudioMode = () => !!ctx.player.audioEl;

  function playerLead() {
    return document.querySelector('cb-window[group="amp"][group-lead]');
  }
  function panelWin(title) {
    return document.querySelector(`cb-window[name="${title}"][group="amp"]`);
  }
  function isVisible() {
    const lead = playerLead();
    return !!(lead && !lead.classList.contains("minimized"));
  }

  // Publish to the activity broker — Buddies presence picks this up and
  // folds it into the next presence broadcast.
  function publishActivity() {
    if (ctx.player.playing && ctx.player.currentItem)
      setMusic({ title: ctx.player.currentItem.title });
    else clearMusic();
  }

  // The now-playing readout never wraps. If the text overflows, scroll it
  // one char-width at a time and wrap around (the text is duplicated with a
  // separator so the loop is seamless). The animation keyframes live in
  // AMP_CHROME_CSS at module top so the keyframe name resolves here.
  function setNowPlaying(text) {
    const el = byId("amp-now-playing");
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    const span = document.createElement("span");
    Object.assign(span.style, {
      display: "inline-block",
      willChange: "transform",
    });
    span.textContent = text;
    el.appendChild(span);
    const measure = () => {
      const singleW = span.scrollWidth;
      if (singleW <= el.clientWidth + 2) {
        span.style.animation = "";
        return;
      }
      span.textContent = text + NOW_PLAYING_SEPARATOR;
      const unitW = span.scrollWidth;
      span.textContent = text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR;
      const charCount = (text + NOW_PLAYING_SEPARATOR).length;
      el.style.setProperty("--scroll-distance", unitW + "px");
      // Step animation: each character-width step happens instantly, then
      // holds for the rest of its interval. Wraps seamlessly because the
      // text is duplicated with a separator and we translate by exactly one
      // copy + separator unit.
      span.style.animation = `amp-now-playing-ticker ${(charCount * STEP_MS) / 1000}s steps(${charCount}) infinite`;
    };
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => requestAnimationFrame(measure));
    } else {
      requestAnimationFrame(measure);
    }
  }

  // ── VFS playlist load ──────────────────────────────────────────────
  async function loadPlaylistFromVFS() {
    try {
      const entries = await vfsList("/Home/Music");
      ctx.MIDI_FILES = entries
        .filter((e) => e.type === "music")
        .map((e) => ({
          file: e.file,
          title: e.artist ? `${e.artist} · ${e.title}` : e.title,
        }));
    } catch (e) {
      console.error("[amp] failed to load /Home/Music:", e);
      ctx.MIDI_FILES = [];
    }
  }

  // ── Backend lifecycle ──────────────────────────────────────────────
  function ensureBackendInit() {
    if (ctx.backendInitPromise) return ctx.backendInitPromise;
    ensureAudio();
    ctx.backendInitPromise = (async () => {
      if (!ctx.backend) {
        const { createBackend } = await import("./backend.js");
        const name = storage.get("cb-backend", "fluidsynth");
        ctx.backend = await createBackend(name);
      }
      await ctx.backend.init(getAudioCtx(), getMasterGain());
    })();
    return ctx.backendInitPromise;
  }

  // ── Winamp-style playlist inside the Playlist panel ────────────────
  // Kept imperative — the row count is volume-heavy and pointer-drag
  // reorder mutates list children directly. The list root is owned
  // by the declarative shell (via VStack() with a ref), but its rows
  // are stamped here as plain divs styled via inline el.style writes.
  // Rows are identified by data-role for hit-testing during reorder
  // (replaces the .amp-playlist-item class selector).
  function populatePlaylist() {
    const list = ctx.playlistList;
    if (!list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    ctx.MIDI_FILES.forEach((item, i) => {
      const row = document.createElement("div");
      row.dataset.role = "amp-playlist-item";
      row.dataset.file = item.file;
      Object.assign(row.style, PLAYLIST_ITEM_STYLE);
      // Last item drops its dashed separator. Re-derived in
      // syncPlaylistOrderFromDom after a reorder.
      if (i === ctx.MIDI_FILES.length - 1) row.style.borderBottom = "none";
      // Hover state via inline listeners since :hover doesn't apply when
      // the row is `is-dragging` (pointer-events: none mid-drag).
      row.addEventListener("pointerenter", () => {
        if (row.dataset.dragging !== "1" && row.dataset.current !== "1") {
          row.style.background = "rgb(var(--c-accent) / 0.08)";
        }
      });
      row.addEventListener("pointerleave", () => {
        if (row.dataset.dragging !== "1" && row.dataset.current !== "1") {
          row.style.background = "";
        }
      });
      row.addEventListener("click", () => {
        if (row._suppressClick) {
          row._suppressClick = false;
          return;
        }
        openAndPlay(item);
      });
      attachReorderHandlers(row, list);

      const num = document.createElement("span");
      num.dataset.role = "amp-playlist-num";
      Object.assign(num.style, PLAYLIST_NUM_STYLE);
      num.textContent = String(i + 1).padStart(2, "0");
      row.appendChild(num);

      const title = document.createElement("span");
      Object.assign(title.style, PLAYLIST_TITLE_STYLE);
      title.textContent = item.title;
      row.appendChild(title);

      const status = document.createElement("span");
      status.dataset.role = "amp-playlist-status";
      Object.assign(status.style, PLAYLIST_STATUS_STYLE);
      row.appendChild(status);

      list.appendChild(row);
    });
  }

  // Winamp-style drag-to-reorder: no native drag image, the row stays in
  // place visually while neighbours swap past it as the cursor crosses
  // their midlines.
  function attachReorderHandlers(li, list) {
    li.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const startY = e.clientY;
      let dragging = false;

      const onMove = (ev) => {
        if (!dragging) {
          if (Math.abs(ev.clientY - startY) < 4) return;
          dragging = true;
          li.dataset.dragging = "1";
          applyPlaylistItemState(li);
          document.body.style.cursor = "var(--cursor-grabbing)";
        }
        // The list lives in the Playlist window's shadow root;
        // document.elementFromPoint returns the shadow HOST (cb-body), not the
        // inner row, so hit-test through the root's own elementFromPoint.
        const hitRoot = /** @type {DocumentOrShadowRoot} */ (
          /** @type {any} */ (list.getRootNode())
        );
        const under = (hitRoot.elementFromPoint(ev.clientX, ev.clientY) || null)?.closest(
          '[data-role="amp-playlist-item"]',
        );
        if (!under || under === li || under.parentNode !== list) return;
        const liIdx = [...list.children].indexOf(li);
        const underIdx = [...list.children].indexOf(under);
        if (liIdx < underIdx) list.insertBefore(li, under.nextSibling);
        else list.insertBefore(li, under);
        syncPlaylistOrderFromDom(list);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (!dragging) return;
        delete li.dataset.dragging;
        applyPlaylistItemState(li);
        document.body.style.cursor = "";
        li._suppressClick = true;
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }

  function syncPlaylistOrderFromDom(list) {
    const byFile = new Map(ctx.MIDI_FILES.map((f) => [f.file, f]));
    ctx.MIDI_FILES = [...list.children]
      .map((el) => byFile.get(el.dataset.file))
      .filter(Boolean);
    const rows = list.querySelectorAll('[data-role="amp-playlist-item"]');
    rows.forEach((/** @type {HTMLElement} */ el, i) => {
      const num = el.querySelector('[data-role="amp-playlist-num"]');
      if (num) num.textContent = String(i + 1).padStart(2, "0");
      // Re-derive the last-row no-border state after reorder.
      el.style.borderBottom = i === rows.length - 1 ? "none" : "1px dashed rgb(var(--c-accent) / 0.15)";
    });
  }

  function setPlaylistLoading(file, on) {
    ctx.player.loadingFile = on ? file : null;
    const list = ctx.playlistList;
    if (!list) return;
    list
      .querySelectorAll('[data-role="amp-playlist-item"]')
      .forEach((/** @type {HTMLElement} */ el) => {
        const isLoading = on && el.dataset.file === file;
        const status = /** @type {HTMLElement} */ (
          el.querySelector('[data-role="amp-playlist-status"]')
        );
        if (!status) return;
        if (isLoading) {
          Object.assign(status.style, {
            WebkitMask: "url(img/icons/pixelarticons/more-horizontal.svg) center/contain no-repeat",
            mask: "url(img/icons/pixelarticons/more-horizontal.svg) center/contain no-repeat",
            backgroundColor: "currentColor",
            display: "inline-block",
            width: "1em",
            height: "1em",
            verticalAlign: "-0.125em",
            animation: "amp-loading-pulse 0.9s ease-in-out infinite",
          });
        } else {
          status.removeAttribute("style");
          Object.assign(status.style, PLAYLIST_STATUS_STYLE);
        }
      });
  }

  async function openAndPlay(item) {
    const isSame = ctx.player.currentItem && ctx.player.currentItem.file === item.file;
    await openPlayer(item);
    if (isSame && ctx.player.playing) return; // already playing this track
    playerPlay();
  }

  function highlightPlaylistItem(file) {
    const list = ctx.playlistList;
    if (!list) return;
    list
      .querySelectorAll('[data-role="amp-playlist-item"]')
      .forEach((/** @type {HTMLElement} */ el) => {
        if (el.dataset.file === file) el.dataset.current = "1";
        else delete el.dataset.current;
        applyPlaylistItemState(el);
      });
  }

  // ── Tray icon plumbing ─────────────────────────────────────────────
  function ensureTrayIcon() {
    // tray.add is idempotent.
    addTray({
      id: "amp",
      label: "Amp",
      icon: "px-audio-waveform",
      onClick: () => toggleAppVisibility("amp"),
      onContextMenu: (e) => openContextMenu(e.clientX, e.clientY, buildTrayMenu()),
    });
  }

  function buildTrayMenu() {
    const hasTrack = !!ctx.player.currentItem;
    const items = [];
    if (hasTrack) {
      items.push({ header: ctx.player.currentItem.title });
    } else {
      items.push({ header: "NO TRACK LOADED" });
    }
    if (ctx.player.playing) {
      items.push({ label: "Pause", icon: "px-pause-solid", action: () => playerPause() });
    } else {
      items.push({
        label: "Play",
        icon: "px-play-solid",
        action: () => playerPlay(),
        disabled: !ctx.player.midi,
      });
    }
    items.push({
      label: "Stop",
      icon: "px-stop",
      action: () => playerStop(),
      disabled: !ctx.player.midi,
    });
    items.push({ separator: true });
    items.push({ label: "Previous", icon: "px-prev", action: () => playerPrev() });
    items.push({ label: "Next", icon: "px-next", action: () => playerNext() });
    items.push({ separator: true });
    items.push({ label: "Show Amp", action: () => openApp("amp"), disabled: isVisible() });
    items.push({ label: "Quit", action: () => quitApp("amp") });
    return items;
  }

  // "Playing AND windows hidden" → animated EQ bars on the tray icon.
  function refreshTrayPlayingState() {
    const lead = /** @type {HTMLElement} */ (playerLead());
    const isHidden = !lead || !!lead.dataset.closed;
    const shouldShow = !!(ctx.player.playing && isHidden);
    if (shouldShow === ctx.lastTrayPlaying) return;
    ctx.lastTrayPlaying = shouldShow;
    updateTray("amp", { playing: shouldShow });
  }

  function refreshTrayLabel() {
    const label = ctx.player.currentItem ? ctx.player.currentItem.title : null;
    updateTray("amp", { label: label || "Amp" });
    const win = panelWin("Amp");
    if (!win) return;
    if (label) win.setAttribute("task-label", label);
    else win.removeAttribute("task-label");
  }

  // Real spectrum-driven EQ — sample 3 log-spaced bands from the FFT
  // analyser each frame, instant-attack + exponential release, and write
  // to CSS custom properties the tray bars read via transform: scaleY().
  function updateTrayEqBars() {
    if (!ctx.lastTrayPlaying) return;
    const analyser = getAnalyserFFT();
    if (!analyser) return;
    if (!ctx.trayEqBuf || ctx.trayEqBuf.length !== analyser.frequencyBinCount) {
      ctx.trayEqBuf = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteFrequencyData(ctx.trayEqBuf);
    // Skip bin 0 (DC). Bands are rough lows / mids / highs at fftSize=128.
    const peak = (lo, hi) => {
      let m = 0;
      for (let i = lo; i <= hi && i < ctx.trayEqBuf.length; i++)
        if (ctx.trayEqBuf[i] > m) m = ctx.trayEqBuf[i];
      return m / 255;
    };
    const bands = [peak(1, 4), peak(5, 15), peak(16, 40)];
    const vars = {};
    for (let i = 0; i < 3; i++) {
      ctx.trayEqDecay[i] = Math.max(bands[i], ctx.trayEqDecay[i] * 0.86);
      vars["--eq-" + (i + 1)] = ctx.trayEqDecay[i].toFixed(3);
    }
    setTrayStyleVars("amp", vars);
  }

  // ── Public lifecycle entry points ──────────────────────────────────
  async function mount() {
    await ensureMounted();
    ensureTrayIcon();
  }

  async function show() {
    await ensureMounted();
    ensureTrayIcon();
    showWindowGroup(playerLead());
    refreshPanelToggleButtons();
    refreshTrayPlayingState();
  }

  function hide() {
    const lead = playerLead();
    if (lead) hideWindowGroup(lead);
    refreshTrayPlayingState();
  }

  // Full teardown — called via the tray Quit menu or by the registry's
  // auto-quit when no windows + no tray icon remain.
  function onQuit() {
    try {
      if (isPlayerPlaying()) playerPause();
    } catch {
      /* ignore */
    }
    stopVizLoop();
    // Remove every window in the cluster from the DOM so the next launch
    // doesn't get duplicates layered on top of the originals. Dispose each
    // window's Solid root first so reactive subscriptions / effects are
    // GC-eligible.
    for (const w of document.querySelectorAll('cb-window[group="amp"]')) {
      try {
        /** @type {any} */ (w)._ampDispose?.();
      } catch {}
      w.remove();
    }
    removeTray("amp");
    ctx.roots.controls = ctx.roots.viz = ctx.roots.playlist = ctx.roots.sequencer = null;
    ctx.vizCanvas = null;
    ctx.seqRoot = null;
    ctx.playlistList = null;
    ctx.trackSeek = null;
    ctx._mounted = false;
    if (_activeInstance === instance) _activeInstance = null;
  }

  // First-time mount: build the four windows, wire UI listeners. Cheap
  // and synchronous — the heavy backend bits load later, only when the
  // user actually presses play (see ensureBackendInit).
  async function ensureMounted() {
    if (ctx._mounted) return;
    ctx._mounted = true;
    await loadPlaylistFromVFS();
    await mountPlayerWindows();
    initMusicPlayer();
    // Backend-selector context menu (right-click anywhere in the Amp
    // cluster, or the gear button).
    initBackendMenu();
  }

  // ── Transport flow ─────────────────────────────────────────────────
  async function openPlayer(item) {
    // Intentionally does NOT show/activate the window. Tray-menu Next/Prev
    // and the rAF auto-advance both go through here.
    if (ctx.player.currentItem && ctx.player.currentItem.file === item.file) return;

    playerStop();
    // Switching from a dropped audio track back to a MIDI playlist item
    // — drop the audio element so the MIDI pipeline takes over.
    if (isAudioMode()) {
      try {
        ctx.player.audioEl.src = "";
      } catch {
        /* best-effort */
      }
      ctx.player.audioEl = null;
      refreshCatToggleButton();
    }
    ctx.player.currentItem = item;
    refreshTrayLabel();
    highlightPlaylistItem(item.file);
    setPlaylistLoading(item.file, true);
    setNowPlaying(item.title);
    byId("amp-time-cur").textContent = "0:00";
    byId("amp-time-tot").textContent = "…";

    try {
      const loaded = await loadMidiFile(item.file);
      ctx.player.midi = loaded.midi;
      ctx.player.midiBuffer = loaded.buffer;
      ctx.player.skipToSec = loaded.skipToSec;
      byId("amp-time-tot").textContent = formatTime(ctx.player.midi.duration);
      ctx.trackSeek?.setMax(secondsToMs(ctx.player.midi.duration));
      ctx.trackSeek?.setValue(0);
      setPlaylistLoading(item.file, false);
      const seqRoot = ctx.seqRoot;
      if (seqRoot) {
        sequencer.resetMutes(seqRoot);
        sequencer.init(seqRoot, ctx.player.midi, {
          onMuteToggle: (trackIdx, channel, muted) => {
            if (ctx.backend && ctx.backend.setChannelMuted && channel >= 0) {
              try {
                ctx.backend.setChannelMuted(channel, muted);
              } catch {
                /* best-effort */
              }
            }
          },
        });
      }
      ctx.player.loadPromise = ensureBackendInit().then(() =>
        ctx.backend.loadMidi(ctx.player.midi, ctx.player.midiBuffer, item.file),
      );
      ctx.player.loadPromise
        .then(syncSequencerCatChannels)
        .catch((e) => console.warn("backend loadMidi failed:", e));
    } catch (e) {
      setPlaylistLoading(item.file, false);
      setNowPlaying("Failed to load: " + item.file);
      console.error(e);
    }
  }

  async function playerPlay() {
    if (isAudioMode()) {
      if (ctx.player.playing) return;
      try {
        await ctx.player.audioEl.play();
      } catch (e) {
        console.warn("[amp] audio play failed:", e);
        return;
      }
      ctx.player.playing = true;
      byId("amp-play").style.display = "none";
      byId("amp-pause").style.display = "";
      setDisplayState("playing");
      refreshTrayPlayingState();
      publishActivity();
      return;
    }
    if (!ctx.player.midi || ctx.player.playing) return;
    ensureAudio();
    const audioCtx = getAudioCtx();
    if (audioCtx.state === "suspended") await audioCtx.resume();

    const originalTitle = byId("amp-now-playing").textContent;
    if (!ctx.backendInitPromise || !ctx.backend || !ctx.backend.isReady(ctx.player.midi)) {
      setNowPlaying("Loading…");
    }
    try {
      await ensureBackendInit();
      if (ctx.player.loadPromise) await ctx.player.loadPromise;
      else
        await ctx.backend.loadMidi(
          ctx.player.midi,
          ctx.player.midiBuffer,
          ctx.player.currentItem && ctx.player.currentItem.file,
        );
    } catch (e) {
      setNowPlaying("Backend init failed");
      console.error(e);
      return;
    }
    setNowPlaying(ctx.player.currentItem ? ctx.player.currentItem.title : originalTitle);

    let startPos = ctx.backend.getPositionSec ? ctx.backend.getPositionSec() : 0;
    if (startPos < 0.01 && ctx.player.skipToSec > 0) startPos = ctx.player.skipToSec;
    await ctx.backend.play(startPos);
    ctx.player.playing = true;
    byId("amp-play").style.display = "none";
    byId("amp-pause").style.display = "";
    setDisplayState("playing");
    startVizLoop();
    startProgressLoop();
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerPause() {
    if (!ctx.player.playing) return;
    if (isAudioMode()) ctx.player.audioEl.pause();
    else if (ctx.backend) ctx.backend.pause();
    ctx.player.playing = false;
    byId("amp-play").style.display = "";
    byId("amp-pause").style.display = "none";
    setDisplayState("paused");
    if (!isAudioMode()) {
      stopProgressLoop();
      pauseVizLoop();
    }
    refreshTrayPlayingState();
    publishActivity();
  }

  function playerStop() {
    if (isAudioMode()) {
      ctx.player.audioEl.pause();
      ctx.player.audioEl.currentTime = 0;
    } else if (ctx.backend) ctx.backend.stop();
    ctx.player.playing = false;
    byId("amp-play").style.display = "";
    byId("amp-pause").style.display = "none";
    ctx.trackSeek?.setValue(0);
    byId("amp-time-cur").textContent = "0:00";
    setDisplayState("stopped");
    if (!isAudioMode()) {
      stopProgressLoop();
      stopVizLoop();
    }
    refreshTrayPlayingState();
    publishActivity();
  }

  function currentIndex() {
    if (!ctx.player.currentItem) return -1;
    return ctx.MIDI_FILES.findIndex((f) => f.file === ctx.player.currentItem.file);
  }

  function pickAdjacent(direction, { wrap }) {
    const total = ctx.MIDI_FILES.length;
    if (total === 0) return -1;
    const cur = currentIndex();
    if (ctx.player.shuffle && total > 1) {
      let n;
      do {
        n = Math.floor(Math.random() * total);
      } while (n === cur);
      return n;
    }
    if (cur < 0) return 0;
    const next = cur + direction;
    if (next >= 0 && next < total) return next;
    return wrap ? (next + total) % total : -1;
  }

  function playerNext() {
    if (isAudioMode()) return;
    const i = pickAdjacent(1, { wrap: true });
    if (i >= 0) openAndPlay(ctx.MIDI_FILES[i]);
  }
  function playerPrev() {
    if (isAudioMode()) return;
    const i = pickAdjacent(-1, { wrap: true });
    if (i >= 0) openAndPlay(ctx.MIDI_FILES[i]);
  }

  function setShuffle(on) {
    ctx.player.shuffle = !!on;
    storage.setBool("cb-shuffle", ctx.player.shuffle);
    updateModeButtons();
  }
  function toggleShuffle() {
    setShuffle(!ctx.player.shuffle);
  }

  function cycleRepeat() {
    const order = ["off", "all", "one"];
    const idx = order.indexOf(ctx.player.repeatMode);
    ctx.player.repeatMode = order[(idx + 1) % order.length];
    storage.set("cb-repeat", ctx.player.repeatMode);
    updateModeButtons();
  }

  function togglePanel(title) {
    const win = /** @type {HTMLElement} */ (panelWin(title));
    if (!win) return;
    const isHidden = win.classList.contains("minimized") || win.dataset.closed;
    if (isHidden) showSingleWindow(win);
    else hideSingleWindow(win);
    refreshPanelToggleButtons();
  }

  function refreshPanelToggleButtons() {
    for (const { btnId, title } of PANEL_TOGGLES) {
      const btn = byId(btnId);
      const win = /** @type {HTMLElement} */ (panelWin(title));
      if (!btn || !win) continue;
      const isOpen = !win.classList.contains("minimized") && !win.dataset.closed;
      if (isOpen) btn.dataset.active = "1";
      else delete btn.dataset.active;
    }
  }

  // Cat-vocals toggle — one-click swap to Hybrid backend.
  function isCatMode() {
    return storage.get("cb-backend", "fluidsynth") === "hybrid";
  }
  async function toggleCatVocals() {
    const turningOn = !isCatMode();
    const btn = byId("amp-cat-toggle");
    if (btn) {
      if (turningOn) btn.dataset.active = "1";
      else delete btn.dataset.active;
    }
    try {
      if (turningOn) await swapBackendInternal("hybrid", null);
      else await swapBackendInternal("fluidsynth", "soundfonts/GeneralUser-GS.sf2");
    } catch (e) {
      console.error("[amp] cat toggle failed:", e);
      refreshCatToggleButton();
    }
  }
  function refreshCatToggleButton() {
    const btn = /** @type {HTMLButtonElement} */ (byId("amp-cat-toggle"));
    if (!btn) return;
    if (isCatMode()) btn.dataset.active = "1";
    else delete btn.dataset.active;
    const audio = isAudioMode();
    btn.disabled = audio;
    tooltip(btn, audio ? "Cat Mode (MIDI only)" : "Cat Mode");
  }

  function syncSequencerCatChannels() {
    const seqRoot = ctx.seqRoot;
    if (!seqRoot) return;
    const chans = ctx.backend?.getCatChannels ? ctx.backend.getCatChannels() : [];
    sequencer.setCatChannels(seqRoot, chans);
  }

  function updateModeButtons() {
    const sh = byId("amp-shuffle");
    if (sh) {
      if (ctx.player.shuffle) sh.dataset.active = "1";
      else delete sh.dataset.active;
      tooltip(sh, "Shuffle: " + (ctx.player.shuffle ? "on" : "off"));
    }
    const rp = byId("amp-repeat");
    if (rp) {
      if (ctx.player.repeatMode !== "off") rp.dataset.active = "1";
      else delete rp.dataset.active;
      // data-repeat-mode drives the AmpToggleBtn's "::after { '1' }"
      // overlay for the repeat-one mode (see styled() above).
      rp.dataset.repeatMode = ctx.player.repeatMode;
      tooltip(rp, "Repeat: " + ctx.player.repeatMode);
    }
  }

  function handleTrackEnd() {
    if (ctx.player.repeatMode === "one") {
      playerStop();
      playerPlay();
      return;
    }
    const next = pickAdjacent(1, { wrap: ctx.player.repeatMode === "all" });
    if (next >= 0) openAndPlay(ctx.MIDI_FILES[next]);
    else playerStop();
  }

  function seekTo(sec) {
    if (isAudioMode()) {
      const dur = ctx.player.audioEl.duration || 0;
      const clamped = Math.max(0, Math.min(dur, sec));
      ctx.player.audioEl.currentTime = clamped;
      ctx.trackSeek?.setValue(secondsToMs(clamped));
      updateTimeReadout(clamped);
      return;
    }
    if (!ctx.player.midi || !ctx.backend) return;
    const dur = ctx.player.midi.duration;
    const clamped = Math.max(0, Math.min(dur, sec));
    ctx.backend.seek(clamped);
    ctx.trackSeek?.setValue(secondsToMs(clamped));
    updateTimeReadout(clamped);
  }

  function updateTimeReadout(curSec) {
    const dur = isAudioMode()
      ? ctx.player.audioEl.duration || 0
      : ctx.player.midi
        ? ctx.player.midi.duration
        : 0;
    const cur = byId("amp-time-cur");
    const tot = byId("amp-time-tot");
    if (!cur || !tot) return;
    if (ctx.player.showRemaining && dur > 0) {
      cur.textContent = "-" + formatTime(Math.max(0, dur - curSec));
    } else {
      cur.textContent = formatTime(curSec);
    }
    tot.textContent = dur > 0 ? "/ " + formatTime(dur) : "─";
  }

  function setDisplayState(state) {
    const el = byId("amp-display-state");
    if (!el) return;
    // CSS var --ps-icon drives the mask-image on the ::before pseudo;
    // opacity dims to 0.45 for paused/stopped, 1 for playing. Pre-set
    // in the AmpBody display block (opacity: 0.45). The state badge's
    // ::before pseudo references --ps-icon via mask: var(--ps-icon).
    const icons = {
      playing: "url(img/icons/pixelarticons/play.svg)",
      paused: "url(img/icons/pixelarticons/v1/pause.svg)",
      stopped: "url(img/icons/pc/stop.svg)",
    };
    el.style.setProperty("--ps-icon", icons[state] || "none");
    el.style.opacity = state === "playing" ? "1" : "0.45";
  }

  function toggleTimeMode() {
    ctx.player.showRemaining = !ctx.player.showRemaining;
    storage.setBool("cb-show-remaining", ctx.player.showRemaining);
    const cur = isAudioMode()
      ? ctx.player.audioEl.currentTime
      : ctx.backend && ctx.player.midi
        ? ctx.backend.getPositionSec()
        : 0;
    updateTimeReadout(cur);
  }

  // Volume slider state. The slider value lives in audio.js (so the gain can
  // be applied even before any backend has loaded); the UI just reflects it.
  function syncVolumeUI() {
    const slider = /** @type {HTMLInputElement} */ (byId("amp-vol"));
    const mute = byId("amp-mute");
    if (slider) slider.value = String(Math.round(getMasterVolume() * 100));
    if (mute) {
      const m = isMuted();
      // Swap the icon — masked SVG via the Icon-style inline mask-image
      // pattern. Width/height inherit from the button's font.
      const iconUrl = m
        ? "img/icons/pixelarticons/v1/volume-x.svg"
        : "img/icons/pixelarticons/volume.svg";
      const ic = document.createElement("span");
      Object.assign(ic.style, {
        display: "inline-block",
        width: "16px",
        height: "16px",
        backgroundColor: "currentColor",
        mask: `url(${iconUrl}) center/contain no-repeat`,
        WebkitMask: `url(${iconUrl}) center/contain no-repeat`,
      });
      mute.replaceChildren(ic);
      if (m) mute.dataset.active = "1";
      else delete mute.dataset.active;
      tooltip(mute, m ? "Unmute" : "Mute");
    }
  }

  function adjustVolume(delta) {
    setMasterVolume(getMasterVolume() + delta);
    if (isMuted() && getMasterVolume() > 0) setMuted(false);
    syncVolumeUI();
  }
  function toggleMute() {
    setMuted(!isMuted());
    syncVolumeUI();
  }

  function playerToggleViz() {
    const idx = VIZ_CYCLE.indexOf(ctx.player.vizMode);
    ctx.player.vizMode = VIZ_CYCLE[(idx + 1) % VIZ_CYCLE.length];
    const canvas = ctx.vizCanvas;
    if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    if (ctx.vizBuffer) {
      ctx.vizBuffer
        .getContext("2d")
        .clearRect(0, 0, ctx.vizBuffer.width, ctx.vizBuffer.height);
    }
    if (ctx.barPeaks) {
      ctx.barPeaks.fill(0);
      ctx.barPeakVel.fill(0);
      if (ctx.barPeakHold) ctx.barPeakHold.fill(0);
    }
  }

  function isPlayerPlaying() {
    return ctx.player.playing;
  }

  // Hot-swap to a different MIDI backend without a page reload.
  async function swapBackendInternal(name, soundfontUrl) {
    ensureAudio();
    const wasPlaying = ctx.player.playing;
    const pos = ctx.backend && ctx.backend.getPositionSec ? ctx.backend.getPositionSec() : 0;
    // The progress loop polls backend.playing and exits when the old backend
    // is stopped below — but its handle is still held in progressLoop, which
    // would block the post-swap startProgressLoop() guard from starting a fresh
    // loop against the new backend.
    stopProgressLoop();
    if (ctx.backend) {
      try {
        ctx.backend.stop();
      } catch {}
      try {
        if (ctx.backend.dispose) ctx.backend.dispose();
      } catch {}
    }
    storage.set("cb-backend", name);
    if (soundfontUrl) storage.set("cb-soundfont", soundfontUrl);
    else storage.remove("cb-soundfont");

    const next = await createBackend(name);
    await next.init(getAudioCtx(), getMasterGain());
    ctx.backend = next;
    ctx.backendInitPromise = Promise.resolve();

    if (ctx.player.midi && ctx.player.midiBuffer) {
      ctx.player.loadPromise = ctx.backend.loadMidi(
        ctx.player.midi,
        ctx.player.midiBuffer,
        ctx.player.currentItem && ctx.player.currentItem.file,
      );
      await ctx.player.loadPromise;
    }
    syncSequencerCatChannels();
    if (wasPlaying) {
      await ctx.backend.play(pos);
      ctx.player.playing = true;
      byId("amp-play").style.display = "none";
      byId("amp-pause").style.display = "";
      setDisplayState("playing");
      startVizLoop();
      startProgressLoop();
      publishActivity();
    } else if (pos > 0) {
      try {
        ctx.backend.seek(pos);
      } catch {}
      ctx.player.pausePos = pos;
    }
  }

  // ── Progress + viz loops (imperative) ──────────────────────────────
  function startProgressLoop() {
    if (ctx.progressLoop) return;
    ctx.progressLoop = startPlaybackLoop({
      backend: ctx.backend,
      midi: ctx.player.midi,
      onTick: (cur) => {
        if (!ctx.trackSeek || !ctx.trackSeek.isScrubbing()) {
          ctx.trackSeek?.setValue(secondsToMs(cur));
          updateTimeReadout(cur);
        }
        const seqRoot = ctx.seqRoot;
        if (seqRoot) {
          const lat = ctx.backend.getLatencySec ? ctx.backend.getLatencySec() : 0;
          sequencer.tick(seqRoot, Math.max(0, cur - lat));
        }
        refreshTrayPlayingState();
        updateTrayEqBars();
      },
      onEnd: () => {
        ctx.progressLoop = null;
        handleTrackEnd();
      },
    });
  }
  function stopProgressLoop() {
    ctx.progressLoop?.stop();
    ctx.progressLoop = null;
  }

  function ensureVizCanvas() {
    const canvas = ctx.vizCanvas;
    if (!canvas || canvas.clientWidth === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const wantW = canvas.clientWidth * dpr;
    const wantH = canvas.clientHeight * dpr;
    if (canvas.width === wantW && canvas.height === wantH && ctx.vizBuffer) return;
    canvas.width = wantW;
    canvas.height = wantH;
    const c2d = canvas.getContext("2d");
    c2d.setTransform(1, 0, 0, 1, 0, 0);
    c2d.scale(dpr, dpr);
    if (!ctx.vizBuffer) ctx.vizBuffer = document.createElement("canvas");
    ctx.vizBuffer.width = canvas.width;
    ctx.vizBuffer.height = canvas.height;
    ctx.player.vizSized = true;
  }

  function vizDraw() {
    const canvas = ctx.vizCanvas;
    const analyserFFT = getAnalyserFFT();
    const analyserWave = getAnalyserWave();
    if (!canvas || !analyserFFT) return;
    ensureVizCanvas();
    const c2d = canvas.getContext("2d");
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const fg = isDark ? "rgba(140, 195, 255, 0.9)" : "rgba(40, 70, 140, 0.85)";

    if (ctx.player.vizMode === "bars") {
      c2d.clearRect(0, 0, W, H);
      const raw = new Uint8Array(analyserFFT.frequencyBinCount);
      analyserFFT.getByteFrequencyData(raw);
      const N_BARS = 48;
      const MIN_BIN = 2;
      const MAX_BIN = raw.length - 1;
      const logRatio = Math.log(MAX_BIN / MIN_BIN);
      if (!ctx.barPeaks || ctx.barPeaks.length !== N_BARS) {
        ctx.barPeaks = new Float32Array(N_BARS);
        ctx.barPeakVel = new Float32Array(N_BARS);
        ctx.barPeakHold = new Uint8Array(N_BARS);
      }
      const HOLD_FRAMES = 18;
      const GRAVITY = 0.00045;
      c2d.fillStyle = fg;
      for (let i = 0; i < N_BARS; i++) {
        const x0 = Math.round((i / N_BARS) * W);
        const x1 = Math.round(((i + 1) / N_BARS) * W);
        const w = Math.max(1, x1 - x0 - 1);
        const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
        const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
        let peak = 0;
        for (let b = lo; b <= hi && b < raw.length; b++) {
          if (raw[b] > peak) peak = raw[b];
        }
        const v = peak / 255;
        const barH = v * H;
        c2d.fillRect(x0, H - barH, w, barH);

        if (v >= ctx.barPeaks[i]) {
          ctx.barPeaks[i] = v;
          ctx.barPeakVel[i] = 0;
          ctx.barPeakHold[i] = HOLD_FRAMES;
        } else if (ctx.barPeakHold[i] > 0) {
          ctx.barPeakHold[i]--;
        } else {
          ctx.barPeakVel[i] += GRAVITY;
          ctx.barPeaks[i] = Math.max(0, ctx.barPeaks[i] - ctx.barPeakVel[i]);
        }
        if (ctx.barPeaks[i] > v + 0.02) {
          const peakY = Math.round(H - ctx.barPeaks[i] * H);
          c2d.fillRect(x0, peakY, w, 2);
        }
      }
      if (ctx.vizBuffer) {
        ctx.vizBuffer
          .getContext("2d")
          .clearRect(0, 0, ctx.vizBuffer.width, ctx.vizBuffer.height);
      }
    } else if (ctx.player.vizMode === "circle") {
      c2d.clearRect(0, 0, W, H);
      if (ctx.vizBuffer) {
        c2d.save();
        c2d.globalAlpha = VIZ_FADE;
        c2d.translate(W / 2, H / 2);
        c2d.rotate(VIZ_ROTATE);
        c2d.scale(VIZ_ZOOM, VIZ_ZOOM);
        c2d.drawImage(
          ctx.vizBuffer,
          0,
          0,
          ctx.vizBuffer.width,
          ctx.vizBuffer.height,
          -W / 2,
          -H / 2,
          W,
          H,
        );
        c2d.restore();
      }

      const data = new Uint8Array(analyserWave.frequencyBinCount);
      analyserWave.getByteTimeDomainData(data);
      const cx = W / 2;
      const cy = H / 2;
      const baseR = Math.min(W, H) * 0.1;
      const ampR = Math.min(W, H) * 0.18;
      c2d.strokeStyle = fg;
      c2d.lineWidth = 1.5;
      c2d.beginPath();
      for (let i = 0; i < data.length; i++) {
        const theta = (i / data.length) * Math.PI * 2;
        const amp = (data[i] - 128) / 128;
        const r = baseR + amp * ampR;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        if (i === 0) c2d.moveTo(x, y);
        else c2d.lineTo(x, y);
      }
      c2d.closePath();
      c2d.stroke();
    } else {
      // Wave mode.
      const dx = (W * (VIZ_ZOOM - 1)) / 2;
      const dy = (H * (VIZ_ZOOM - 1)) / 2;
      c2d.clearRect(0, 0, W, H);
      if (ctx.vizBuffer) {
        c2d.save();
        c2d.globalAlpha = VIZ_FADE;
        c2d.drawImage(
          ctx.vizBuffer,
          0,
          0,
          ctx.vizBuffer.width,
          ctx.vizBuffer.height,
          -dx,
          -dy,
          W + 2 * dx,
          H + 2 * dy,
        );
        c2d.restore();
      }

      const data = new Uint8Array(analyserWave.frequencyBinCount);
      analyserWave.getByteTimeDomainData(data);
      c2d.strokeStyle = fg;
      c2d.lineWidth = 1.5;
      c2d.beginPath();
      for (let i = 0; i < data.length; i++) {
        const x = (i / (data.length - 1)) * W;
        const y = (1 - data[i] / 255) * H;
        if (i === 0) c2d.moveTo(x, y);
        else c2d.lineTo(x, y);
      }
      c2d.stroke();
    }

    if (
      (ctx.player.vizMode === "wave" || ctx.player.vizMode === "circle") &&
      ctx.vizBuffer
    ) {
      const bctx = ctx.vizBuffer.getContext("2d");
      bctx.clearRect(0, 0, ctx.vizBuffer.width, ctx.vizBuffer.height);
      bctx.drawImage(canvas, 0, 0);
    }
  }

  function startVizLoop() {
    ensureVizCanvas();
    if (ctx.player.rafId) return;
    const tick = () => {
      vizDraw();
      ctx.player.rafId = requestAnimationFrame(tick);
    };
    ctx.player.rafId = requestAnimationFrame(tick);
  }
  function pauseVizLoop() {
    if (ctx.player.rafId) cancelAnimationFrame(ctx.player.rafId);
    ctx.player.rafId = null;
  }
  function stopVizLoop() {
    pauseVizLoop();
    const canvas = ctx.vizCanvas;
    if (canvas) canvas.getContext("2d").clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    if (ctx.vizBuffer) {
      ctx.vizBuffer
        .getContext("2d")
        .clearRect(0, 0, ctx.vizBuffer.width, ctx.vizBuffer.height);
    }
  }

  // ── Declarative shells (one per cluster window) ────────────────────
  // Each shell renders into its own placeholder via render(). Structure
  // declared with pc-ui widgets (Container/Span/Button/Slider/Canvas/List);
  // runtime content (text, class flips, button visibility) is poked
  // through byId() / refs the same way the imperative wireUp used to do it.
  function ControlsBody() {
    return AmpBody(
      null,
      // Display grid: time box (col 1, both rows) + track box (col 2 row 1)
      // + volume row (col 2 row 2). Time is auto-sized; track fills.
      Box(
        {
          style: {
            display: "grid",
            gridTemplateColumns: "auto 1fr",
            gridTemplateRows: "auto auto",
            gap: "3px 6px",
            minWidth: 0,
          },
        },
        DisplayPanel(
          {
            style: {
              gridColumn: 1,
              gridRow: "1 / span 2",
              flexDirection: "column",
              alignItems: "flex-end",
              justifyContent: "center",
              gap: 0,
              padding: "5px 10px",
              minWidth: 88,
            },
          },
          Box(
            {
              id: "amp-time-cur",
              style: {
                fontFamily: '"Bitcount Single Ink", "VT323", monospace',
                fontSize: 20,
                lineHeight: 1,
                letterSpacing: "0.04em",
                color: "rgb(var(--c-accent) / 1)",
                textShadow: "0 0 6px rgb(var(--c-accent) / 0.45)",
                flex: "0 0 auto",
                cursor: "var(--cursor-pointer)",
              },
            },
            "0:00",
          ),
          Box(
            {
              style: {
                display: "flex",
                alignItems: "center",
                gap: 4,
                fontFamily: '"VT323", monospace',
                fontSize: 12,
                color: "rgb(var(--c-fg) / 0.55)",
                letterSpacing: "0.05em",
              },
            },
            // Display-state badge: SVG mask flipped via inline style on JS
            // state changes (play/pause/stop). Sized to inherit currentColor.
            Box({
              id: "amp-display-state",
              style: {
                fontFamily: '"VT323", monospace',
                fontSize: 12,
                lineHeight: 1,
                color: "rgb(var(--c-accent) / 0.9)",
                opacity: 0.45,
                "&::before": {
                  content: '""',
                  display: "inline-block",
                  width: "1em",
                  height: "1em",
                  verticalAlign: "-0.125em",
                  backgroundColor: "currentColor",
                  mask: "var(--ps-icon, none) center/contain no-repeat",
                  WebkitMask: "var(--ps-icon, none) center/contain no-repeat",
                },
              },
            }),
            Label({ text: "─" }),
          ),
        ),
        DisplayPanel(
          {
            style: {
              gridColumn: 2,
              gridRow: 1,
              alignItems: "center",
            },
          },
          // amp-now-playing: text container with overflow + ticker animation
          // wired via inline style on the inner span when text overflows.
          Box(
            {
              id: "amp-now-playing",
              style: {
                fontFamily: '"Bitcount Single Ink", "VT323", monospace',
                fontSize: 16,
                lineHeight: 1.1,
                textAlign: "left",
                color: "rgb(var(--c-fg) / 0.85)",
                overflow: "hidden",
                whiteSpace: "nowrap",
                flex: "1 1 auto",
                minWidth: 0,
              },
            },
            "— No file —",
          ),
        ),
        Box(
          {
            style: {
              gridColumn: 2,
              gridRow: 2,
              display: "flex",
              alignItems: "center",
              gap: 4,
              minWidth: 0,
            },
          },
          MiniMuteBtn({ id: "amp-mute" }, Icon({ name: "volume" })),
          Slider({
            min: 0,
            max: 100,
            value: 80,
            ariaLabel: "Volume",
            ref: (el) => {
              el.id = "amp-vol";
              // Compact volume slider: fixed width that wins over a generic
              // flex: 1 (default would dominate the row). Also styles the
              // native track + thumb to match the Winamp aesthetic.
              Object.assign(el.style, {
                flex: "0 1 100px",
                minWidth: "80px",
                margin: 0,
                appearance: "none",
                WebkitAppearance: "none",
                height: "6px",
                background: "rgb(var(--c-accent) / 0.18)",
                cursor: "var(--cursor-pointer)",
              });
            },
          }),
          Spacer(),
          MiniToggleBtn({ id: "amp-toggle-viz" }, "VZ"),
          MiniToggleBtn({ id: "amp-toggle-playlist" }, "PL"),
          MiniToggleBtn({ id: "amp-toggle-sequencer" }, "SQ"),
        ),
      ),
      // amp-progress: SeekBar is appended into here imperatively in initMusicPlayer.
      Box({ id: "amp-progress", style: { display: "block" } }),
      // Transport controls — prev / play / pause / stop / next, then eject,
      // then shuffle/repeat/cat toggles. All buttons share AmpBtn base; the
      // three toggles add data-active flips for the lit state.
      Box(
        {
          style: {
            display: "flex",
            gap: 4,
            alignItems: "center",
            flexWrap: "wrap",
          },
        },
        AmpBtn({ id: "amp-prev" }, Icon({ name: "pixelarticons/v1:prev" })),
        AmpBtn({ id: "amp-play" }, Icon({ name: "pc:play-solid" })),
        AmpBtn(
          { id: "amp-pause", style: { display: "none" } },
          Icon({ name: "pixelarticons/v1:pause" }),
        ),
        AmpBtn({ id: "amp-stop" }, Icon({ name: "pc:stop" })),
        AmpBtn({ id: "amp-next" }, Icon({ name: "pixelarticons/v1:next" })),
        SpacerSm(),
        AmpBtn({ id: "amp-eject" }, Icon({ name: "pc:eject" })),
        Spacer(),
        AmpToggleBtn({ id: "amp-shuffle" }, Icon({ name: "shuffle" })),
        AmpToggleBtn({ id: "amp-repeat" }, Icon({ name: "repeat" })),
        AmpToggleBtn({ id: "amp-cat-toggle" }, Icon({ name: "noun-project:cat-pixel" })),
      ),
    );
  }

  function VizBody() {
    return AmpBody(
      // viz body removes the padding + gap so the canvas fills edge-to-edge.
      { style: { padding: 0, gap: 0 } },
      Canvas({
        id: "amp-viz",
        width: 320,
        height: 120,
        style: {
          display: "block",
          width: "100%",
          height: "100%",
          border: "none",
          background: "rgb(var(--c-accent) / 0.04)",
          imageRendering: "pixelated",
          // Mobile: the cluster stacks vertically; bump the bg so an empty
          // canvas doesn't read as a blank gap.
          "@media (prefers-color-scheme: dark)": {
            borderColor: "rgb(120 180 255 / 0.4)",
            background: "rgb(100 170 255 / 0.03)",
          },
        },
        ref: (el) => {
          ctx.vizCanvas = /** @type {HTMLCanvasElement} */ (el);
        },
      }),
    );
  }

  function PlaylistBody() {
    return AmpBody(
      { style: { padding: 0, gap: 0 } },
      VStack({
        id: "amp-playlist",
        style: {
          listStyle: "none",
          margin: 0,
          padding: 0,
          border: "none",
          background: "rgb(var(--c-accent) / 0.04)",
          fontFamily: '"VT323", monospace',
          fontSize: 14,
          overflowY: "auto",
          height: "100%",
          minHeight: 0,
        },
        ref: (el) => {
          ctx.playlistList = /** @type {HTMLDivElement} */ (el);
        },
      }),
    );
  }

  function SequencerBody() {
    // The sequencer body is row-flex (two panes: fixed labels on left,
    // scrolling notes on right). The playhead overlay is positioned over
    // the scroll pane via inline styles set in sequencer.js's tick(). The
    // pane children are tagged with data-seq so sequencer.js can find them
    // (replaces the .amp-sequencer-* class queries).
    return AmpBody(
      {
        id: "amp-sequencer",
        style: {
          padding: 0,
          gap: 0,
          color: "rgb(var(--c-fg) / 0.85)",
          flexDirection: "row",
          position: "relative",
        },
        ref: (el) => {
          ctx.seqRoot = el;
        },
      },
      Box({
        "data-seq": "labels",
        style: {
          flex: "0 0 auto",
          width: 90,
          overflow: "hidden",
          borderRight: "1px solid rgb(var(--c-accent) / 0.25)",
          background: "rgb(var(--c-accent) / 0.06)",
          fontFamily: '"VT323", monospace',
          fontSize: 12,
        },
      }),
      Box(
        {
          "data-seq": "scroll",
          style: {
            flex: "1 1 auto",
            minWidth: 0,
            overflowX: "auto",
            overflowY: "auto",
            background: "rgb(var(--c-accent) / 0.03)",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
          },
        },
        Canvas({
          "data-seq": "canvas",
          style: {
            display: "block",
            // width + height are sized in sequencer.js (duration × PX_PER_SEC,
            // tracks × ROW_HEIGHT) so the canvas itself drives the scroll.
          },
        }),
      ),
      Box({
        "data-seq": "playhead",
        style: {
          position: "absolute",
          top: 0,
          bottom: 0,
          width: 1,
          background: "rgba(220, 60, 60, 0.95)",
          pointerEvents: "none",
          // left is set in sequencer.js so it tracks panel-resize.
        },
      }),
    );
  }

  // Helper: render a Solid component into a window's body container,
  // bracketed by the activeWin / activeCss switch so emotion classes
  // land in the right shadow root. The mount container uses
  // display:contents so the AmpBody inside takes the full flex slot
  // from cb-body's shadow root. Identified by data-amp-mount instead
  // of a className so this file ships zero class names.
  function renderInto(win, root, ComponentFn) {
    const container = root.querySelector("[data-amp-mount]");
    if (!container) throw new Error("[amp] body container missing after mount");
    const prevWin = activeWin.current;
    const prevCss = activeCss.current;
    activeWin.current = /** @type {any} */ (win);
    activeCss.current = makeEmotionInstance(/** @type {any} */ (win).$root);
    let dispose = null;
    try {
      dispose = render(ComponentFn, container);
    } finally {
      activeWin.current = prevWin;
      activeCss.current = prevCss;
    }
    /** @type {any} */ (win)._ampDispose = dispose;
  }

  function makeBody() {
    const c = document.createElement("div");
    c.dataset.ampMount = "1";
    c.style.display = "contents";
    return c;
  }

  // Mount the four Amp windows as a single group, then re-run the
  // desktop layout so the cluster gets its hardcoded position+size.
  async function mountPlayerWindows() {
    // startClosed: built + data-closed=1 so no task buttons appear at
    // boot. show() clears data-closed via showWindowGroup when the user
    // actually opens Amp.
    await Promise.all([
      mountWindow({
        app: "amp",
        title: "Amp",
        minId: "dock-amp",
        minimized: true,
        startClosed: true,
        noResize: true,
        noMaximize: true,
        group: "amp",
        groupLead: true,
        width: PLAYER_W,
        height: CTRL_H,
        isolated: true,
        // × on the lead = full quit (stops audio, drops tray). Hide-to-tray
        // is the tray-icon toggle path — see ensureTrayIcon's onClick.
        onClose: () => quitApp("amp"),
        body: makeBody,
        setup: (win, root) => {
          ctx.roots.controls = root;
          renderInto(win, root, ControlsBody);
        },
      }),
      mountWindow({
        app: "amp",
        title: "Viz",
        minId: "dock-viz",
        minimized: true,
        startClosed: true,
        resizeY: true,
        noMaximize: true,
        group: "amp",
        width: PLAYER_W,
        height: VIZ_H,
        dockTo: "Amp",
        dockSide: "bottom",
        isolated: true,
        body: makeBody,
        setup: (win, root) => {
          ctx.roots.viz = root;
          renderInto(win, root, VizBody);
        },
      }),
      mountWindow({
        app: "amp",
        title: "Playlist",
        minId: "dock-playlist",
        minimized: true,
        startClosed: true,
        resizeY: true,
        noMaximize: true,
        group: "amp",
        width: PLAYLIST_W,
        height: PLAYLIST_H,
        dockTo: "Amp",
        dockSide: "right",
        isolated: true,
        body: makeBody,
        setup: (win, root) => {
          ctx.roots.playlist = root;
          renderInto(win, root, PlaylistBody);
        },
      }),
      mountWindow({
        app: "amp",
        title: "Sequencer",
        minId: "dock-sequencer",
        minimized: true,
        startClosed: true,
        resizeY: true,
        noMaximize: true,
        group: "amp",
        width: PLAYER_W,
        height: SEQUENCER_H,
        dockTo: "Viz",
        dockSide: "bottom",
        userClosed: true,
        isolated: true,
        body: makeBody,
        setup: (win, root) => {
          ctx.roots.sequencer = root;
          renderInto(win, root, SequencerBody);
        },
      }),
    ]);
    // Apply persisted dock topology + open/closed state before laying out so
    // subordinates land where the user last left them, with the panels they
    // had open last session reopened (overriding the userClosed defaults).
    const { restoreClusterDocks, restoreClusterOpenState } = await import(
      "../../components/cb-window.js"
    );
    restoreClusterDocks("amp");
    restoreClusterOpenState("amp");

    // Mobile stacker — Amp controls fixed on top, the visible subordinates
    // (Viz / Playlist / Sequencer) split the remaining vertical space.
    function layoutMobile(wa) {
      for (const w of document.querySelectorAll('cb-window[group="amp"].maximized')) {
        unmaximizeWindow(/** @type {HTMLElement} */ (w));
      }
      const ctrlH = 132;
      const isOpen = (title) => {
        // mountWindow stamps the manifest's `title` as the `name=` attr
        // on cb-window (since the literal `title=` would render as a
        // native browser tooltip). Use the same selector shape that
        // panelWin() and window-manager use.
        const el = /** @type {HTMLElement|null} */ (
          document.querySelector(`cb-window[group="amp"][name="${title}"]`)
        );
        if (!el) return false;
        return el.dataset.closed !== "1" && !el.classList.contains("minimized");
      };
      const subs = ["Viz", "Playlist", "Sequencer"].filter(isOpen);
      const free = Math.max(0, wa.height - ctrlH);
      const each = subs.length ? Math.floor(free / subs.length) : 0;
      const x = wa.left;
      const w = wa.width;
      let y = wa.top;
      setWindowGeom("Amp", { left: x, top: y, width: w, height: ctrlH }, "amp");
      y += ctrlH;
      for (let i = 0; i < subs.length; i++) {
        const h = i === subs.length - 1 ? wa.height - (y - wa.top) : each;
        setWindowGeom(subs[i], { left: x, top: y, width: w, height: h }, "amp");
        y += h;
      }
    }

    let mobileLastWA = null;
    if (isMobile()) {
      busOn(TOPIC_WINDOWS_CHANGED, () => {
        if (mobileLastWA) layoutMobile(mobileLastWA);
      });
    }

    onLayout(({ wa, snap }) => {
      if (isMobile()) {
        mobileLastWA = wa;
        layoutMobile(wa);
        return;
      }
      const P = 30;
      const gap = 20;
      const sideWidth = 340;
      const midLeft = snap(wa.left + P + sideWidth + gap);
      const playerY = wa.top + P + 100;
      setWindowGeom(
        "Amp",
        { left: midLeft, top: playerY, width: PLAYER_W, height: CTRL_H },
        "amp",
      );
      seedWindowSize("Viz", { width: PLAYER_W, height: VIZ_H }, "amp");
      seedWindowSize("Playlist", { width: PLAYLIST_W, height: PLAYLIST_H }, "amp");
      seedWindowSize("Sequencer", { width: PLAYER_W, height: SEQUENCER_H }, "amp");
      reflowCluster("amp");
    });
  }

  // Wire up Amp's UI listeners. Called exactly once on first mount,
  // after every window's body has rendered (so byId() resolves).
  function initMusicPlayer() {
    populatePlaylist();
    const viz = ctx.vizCanvas;
    if (viz) {
      viz.style.cursor = "var(--cursor-pointer)";
      tooltip(viz, "Toggle visualization");
      viz.addEventListener("click", playerToggleViz);
    }
    const progress = byId("amp-progress");
    if (progress) {
      ctx.trackSeek = SeekBar(
        /** @type {any} */ ({
          ariaLabel: "Track position",
          onScrub: (ms) => {
            if (!ctx.player.midi || !ctx.backend) return;
            seekTo(ms * SEC_PER_MS);
          },
        }),
      );
      progress.appendChild(ctx.trackSeek.el);
    }

    const timeEl = byId("amp-time-cur");
    if (timeEl) {
      tooltip(timeEl, "Toggle remaining / elapsed");
      timeEl.addEventListener("click", toggleTimeMode);
    }

    const play = byId("amp-play");
    if (play) {
      tooltip(play, "Play");
      play.addEventListener("click", playerPlay);
    }
    const pause = byId("amp-pause");
    if (pause) {
      tooltip(pause, "Pause");
      pause.addEventListener("click", playerPause);
    }
    const stop = byId("amp-stop");
    if (stop) {
      tooltip(stop, "Stop");
      stop.addEventListener("click", playerStop);
    }
    const prev = byId("amp-prev");
    if (prev) {
      tooltip(prev, "Previous");
      prev.addEventListener("click", playerPrev);
    }
    const next = byId("amp-next");
    if (next) {
      tooltip(next, "Next");
      next.addEventListener("click", playerNext);
    }
    const shuffle = byId("amp-shuffle");
    if (shuffle) shuffle.addEventListener("click", toggleShuffle);
    const repeat = byId("amp-repeat");
    if (repeat) repeat.addEventListener("click", cycleRepeat);
    const catToggle = byId("amp-cat-toggle");
    if (catToggle) catToggle.addEventListener("click", toggleCatVocals);
    const eject = byId("amp-eject");
    if (eject) {
      tooltip(eject, "Open File…");
      eject.addEventListener("click", openFilePicker);
    }
    const PANEL_TOGGLE_TIPS = {
      "amp-toggle-viz": "Toggle Visualizer",
      "amp-toggle-playlist": "Toggle Playlist",
      "amp-toggle-sequencer": "Toggle Sequencer",
    };
    for (const { btnId, title } of PANEL_TOGGLES) {
      const btn = byId(btnId);
      if (btn) {
        tooltip(btn, PANEL_TOGGLE_TIPS[btnId] || title);
        btn.addEventListener("click", () => togglePanel(title));
      }
    }
    const mute = byId("amp-mute");
    if (mute) mute.addEventListener("click", toggleMute);
    const vol = byId("amp-vol");
    if (vol) {
      tooltip(/** @type {HTMLElement} */ (vol), "Volume");
      vol.addEventListener("input", (e) => {
        setMasterVolume(parseInt(/** @type {HTMLInputElement} */ (e.target).value, 10) / 100);
        if (isMuted() && getMasterVolume() > 0) setMuted(false);
        syncVolumeUI();
      });
    }

    updateModeButtons();
    refreshCatToggleButton();
    refreshPanelToggleButtons();
    busOn(TOPIC_BEFORE_CLOSE, (closedWin) => {
      if (closedWin && closedWin.getAttribute("group") === "amp") {
        queueMicrotask(refreshPanelToggleButtons);
      }
    });
    syncVolumeUI();
    setDisplayState("stopped");
    const lead = /** @type {any} */ (playerLead());
    if (lead) lead.setKeyHandler(onPlayerKey);
  }

  function onPlayerKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (isTextInput(e)) return false;

    switch (e.key) {
      case " ":
        if (ctx.player.playing) playerPause();
        else playerPlay();
        return true;
      case "ArrowLeft":
        if (e.shiftKey) playerPrev();
        else if (isAudioMode()) seekTo(ctx.player.audioEl.currentTime - 5);
        else if (ctx.backend && ctx.player.midi) seekTo(ctx.backend.getPositionSec() - 5);
        return true;
      case "ArrowRight":
        if (e.shiftKey) playerNext();
        else if (isAudioMode()) seekTo(ctx.player.audioEl.currentTime + 5);
        else if (ctx.backend && ctx.player.midi) seekTo(ctx.backend.getPositionSec() + 5);
        return true;
      case "ArrowUp":
        adjustVolume(0.05);
        return true;
      case "ArrowDown":
        adjustVolume(-0.05);
        return true;
      case "m":
      case "M":
        toggleMute();
        return true;
    }
    return false;
  }

  // File-opener entry point. Two paths:
  //   • Native MIDI (record carries `file:` for fetch, no kind) → the
  //     FluidSynth pipeline.
  //   • OS-dragged audio (kind='audio') → an <audio> element driven by
  //     the same transport UI.
  async function openFile(entry) {
    if (!entry) return;
    if (entry.kind === "audio") return openAudioEntry(entry);
    if (!entry.file) return;
    const item = {
      file: entry.file,
      title: entry.artist ? entry.artist + " · " + entry.title : entry.title,
    };
    return show().then(() => openAndPlay(item));
  }

  async function openFilePicker() {
    const path = await pickPath({
      title: "Open Music",
      mode: "file",
      startPath: "/Home/Music",
      okLabel: "Open",
    });
    if (!path) return;
    let entry;
    try {
      entry = await vfsStat(path);
    } catch (e) {
      console.error("[amp] stat failed for", path, e);
      return;
    }
    if (!entry) return;
    return openFile({ ...entry, path });
  }

  async function openAudioEntry(entry) {
    await show();
    playerStop();
    if (ctx.backend) {
      try {
        if (ctx.backend.stop) ctx.backend.stop();
      } catch {
        /* best-effort */
      }
    }
    ctx.player.midi = null;
    ctx.player.midiBuffer = null;
    ctx.player.skipToSec = 0;
    const seqRoot = ctx.seqRoot;
    if (seqRoot) sequencer.resetMutes(seqRoot);

    if (!ctx.player.audioEl) {
      ctx.player.audioEl = createAudioElement();
      refreshCatToggleButton();
    }
    const { readURL } = await import("../../vfs/index.js");
    let url;
    try {
      url = await readURL(entry.path);
    } catch (e) {
      console.error("[amp] readURL failed:", e);
      return;
    }
    ctx.player.audioEl.src = url;
    ctx.player.currentItem = {
      file: entry.path,
      title: entry.title || entry.name || entry.origName || "Audio",
    };
    setNowPlaying(ctx.player.currentItem.title);
    refreshTrayLabel();
    await playerPlay();
  }

  function createAudioElement() {
    const el = new Audio();
    el.preload = "metadata";
    el.addEventListener("loadedmetadata", () => {
      const dur = el.duration || 0;
      ctx.trackSeek?.setMax(secondsToMs(dur));
      ctx.trackSeek?.setValue(0);
      updateTimeReadout(0);
    });
    el.addEventListener("timeupdate", () => {
      if (!ctx.trackSeek || ctx.trackSeek.isScrubbing()) return;
      ctx.trackSeek.setValue(secondsToMs(el.currentTime));
      updateTimeReadout(el.currentTime);
    });
    el.addEventListener("ended", () => {
      ctx.player.playing = false;
      byId("amp-play").style.display = "";
      byId("amp-pause").style.display = "none";
      setDisplayState("stopped");
      refreshTrayPlayingState();
      publishActivity();
    });
    return el;
  }

  // Expose swapBackend / isAudioMode on the instance so menu.js can
  // reach the running cluster — see the module-level re-exports below.
  const instance = {
    show,
    hide,
    isVisible,
    mount,
    onQuit,
    openFile,
    swapBackend: swapBackendInternal,
    isAudioMode,
  };
  _activeInstance = instance;
  return instance;
}

// ── Module-level facades for menu.js ────────────────────────────────
// menu.js (the MIDI backend selector) imports swapBackend + isAudioMode
// from this module. They route through the live Amp instance. If no
// instance is running, both no-op / return false.

export async function swapBackend(name, soundfontUrl) {
  if (!_activeInstance) return;
  return _activeInstance.swapBackend(name, soundfontUrl);
}

export function isAudioMode() {
  return !!_activeInstance && _activeInstance.isAudioMode();
}

