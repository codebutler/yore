// Per-track activity sequencer for Amp. Renders one row
// per non-empty MIDI track at a real px-per-second scale so timing reads
// musically, then auto-scrolls horizontally during playback so the
// playhead stays centered in the scroll viewport (PLAYHEAD_FRAC).
//
// Two-pane layout inside the panel body:
//
//   ┌─────────┬──────────────────────────────────┐
//   │ ● Drums │ ██ ██ ██ ██ ██ ██ ██ ██  ...     │
//   │ ● Bass  │ ███    ███    ███    ███         │
//   │ ● Piano │ ██ ████   ██  █████              │
//   │         │              ╵  playhead         │
//   └─────────┴──────────────────────────────────┘
//     labels      horizontally-scrolling notes
//
// Labels are plain DOM (so the mute dots stay clickable and don't scroll
// out of view). Notes are a single offscreen-rendered canvas wider than
// the scroll pane; tick() just snaps scrollLeft each frame.
//
// All styling lives in inline el.style writes — this module ships zero
// class names. Elements are identified by data-seq= attributes that the
// SequencerBody shell stamps; mute/cat state tracked via data-state
// attrs on the per-track rows.

const PX_PER_SEC = 60;
const PLAYHEAD_FRAC = 0.5;
const ROW_HEIGHT = 20;
const ROW_GAP = 2;

// Deterministic-but-distinct hue per track index. Golden-angle spacing
// keeps adjacent tracks visually separable.
function colorFor(idx) {
  return `hsl(${(idx * 137.5) % 360} 60% 55%)`;
}

function trackName(track, idx) {
  if (track.name && track.name.trim()) return track.name.trim();
  if (track.instrument && track.instrument.name) return track.instrument.name;
  if (typeof track.channel === "number") return "Channel " + (track.channel + 1);
  return "Track " + (idx + 1);
}

function activeTracks(midi) {
  return midi.tracks.filter((t) => t.notes && t.notes.length > 0);
}

// Per-root state. Keyed by the panel root element so multiple sequencer
// instances (hypothetically) wouldn't collide.
const state = new WeakMap();

function findEls(root) {
  return {
    labels: root.querySelector('[data-seq="labels"]'),
    scroll: root.querySelector('[data-seq="scroll"]'),
    canvas: root.querySelector('[data-seq="canvas"]'),
    playhead: root.querySelector('[data-seq="playhead"]'),
  };
}

// Apply per-row visual state (muted color tint, cat-mode indicator visibility).
function applyRowState(row, color, isMuted, isCat) {
  row.style.color = isMuted ? "rgb(var(--c-fg) / 0.45)" : "rgb(var(--c-fg) / 0.85)";
  const dot = /** @type {HTMLElement|null} */ (row.querySelector('[data-seq="dot"]'));
  if (dot) {
    dot.style.background = isMuted ? "transparent" : color;
    dot.style.borderColor = isMuted ? color : "transparent";
  }
  const cat = /** @type {HTMLElement|null} */ (row.querySelector('[data-seq="cat"]'));
  if (cat) cat.style.display = isCat ? "inline-block" : "none";
}

function buildLabels(labelsEl, tracks, ctx) {
  while (labelsEl.firstChild) labelsEl.removeChild(labelsEl.firstChild);
  // Rows live inside an inner wrapper so we can translateY it in lockstep
  // with the scroll pane's vertical scroll (labelsEl itself has overflow:
  // hidden so it can't scroll natively).
  const inner = document.createElement("div");
  inner.dataset.seq = "labels-inner";
  ctx.labelsInner = inner;
  labelsEl.appendChild(inner);
  tracks.forEach((t, i) => {
    const color = colorFor(i);
    const row = document.createElement("div");
    row.dataset.seq = "row";
    Object.assign(row.style, {
      display: "flex",
      alignItems: "center",
      gap: "6px",
      padding: "0 6px",
      boxSizing: "border-box",
      height: ROW_HEIGHT + "px",
    });

    const dot = document.createElement("span");
    dot.dataset.seq = "dot";
    Object.assign(dot.style, {
      flex: "0 0 auto",
      width: "10px",
      height: "10px",
      borderRadius: "50%",
      background: color,
      border: "1px solid transparent",
      cursor: "var(--cursor-pointer)",
    });
    dot.addEventListener("click", (e) => {
      e.stopPropagation();
      const nowMuted = !ctx.muted.has(i);
      if (nowMuted) ctx.muted.add(i);
      else ctx.muted.delete(i);
      const isCat = typeof t.channel === "number" && ctx.catChannels.has(t.channel);
      applyRowState(row, color, nowMuted, isCat);
      renderCanvas(ctx);
      if (ctx.onMuteToggle) {
        const channel = typeof t.channel === "number" ? t.channel : -1;
        ctx.onMuteToggle(i, channel, nowMuted);
      }
    });
    row.appendChild(dot);

    const name = document.createElement("span");
    Object.assign(name.style, {
      flex: "1 1 auto",
      minWidth: 0,
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });
    name.textContent = trackName(t, i);
    row.appendChild(name);

    // Cat-mode indicator: SVG mask of the cat-pixel icon. Hidden by
    // default; toggled to inline-block when this track's channel is
    // routed through the cat synth (see applyRowState).
    const cat = document.createElement("span");
    cat.dataset.seq = "cat";
    Object.assign(cat.style, {
      display: "none",
      width: "12px",
      height: "12px",
      backgroundColor: "currentColor",
      mask: "url(img/icons/noun-project/cat-pixel.svg) center/contain no-repeat",
      WebkitMask: "url(img/icons/noun-project/cat-pixel.svg) center/contain no-repeat",
    });
    cat.title = "Cat mode: this track is replaced with cat sounds";
    row.appendChild(cat);

    const startMuted = ctx.muted.has(i);
    const startCat = typeof t.channel === "number" && ctx.catChannels.has(t.channel);
    applyRowState(row, color, startMuted, startCat);

    inner.appendChild(row);
  });
}

// Public: update which channels are routed through the cat synth and
// repaint the per-row indicator. Called by Amp after backend
// loadMidi resolves and after a backend swap.
export function setCatChannels(root, channels) {
  const ctx = state.get(root);
  if (!ctx) return;
  ctx.catChannels = new Set(channels || []);
  const rows = ctx.labelsInner?.querySelectorAll('[data-seq="row"]');
  if (!rows) return;
  ctx.tracks.forEach((t, i) => {
    const row = rows[i];
    if (!row) return;
    const color = colorFor(i);
    const isMuted = ctx.muted.has(i);
    const isCat = typeof t.channel === "number" && ctx.catChannels.has(t.channel);
    applyRowState(row, color, isMuted, isCat);
  });
}

function renderCanvas(ctx) {
  const { canvas, scroll, midi, tracks } = ctx;
  if (!canvas || !scroll || !midi) return;
  const dur = midi.duration || 1;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, Math.ceil(dur * PX_PER_SEC));
  // Match the canvas height to the actual track grid so labels line up
  // 1:1 with note rows even when the scroll pane is taller (extra space
  // shows as background below the last row).
  const cssH = Math.max(ROW_HEIGHT, tracks.length * ROW_HEIGHT);
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const c = canvas.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, cssW, cssH);

  // Row striping for legibility.
  c.fillStyle = "rgba(0, 0, 0, 0.045)";
  for (let i = 0; i < tracks.length; i++) {
    if (i % 2 === 0) c.fillRect(0, i * ROW_HEIGHT, cssW, ROW_HEIGHT);
  }

  // Bar-line ticks every second so the eye reads tempo even without
  // an explicit ruler. Subtle so they don't compete with notes.
  c.fillStyle = "rgba(0, 0, 0, 0.06)";
  for (let s = 1; s * PX_PER_SEC < cssW; s++) {
    c.fillRect(s * PX_PER_SEC, 0, 1, cssH);
  }

  const noteH = Math.max(2, ROW_HEIGHT - ROW_GAP * 2);
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const isMuted = ctx.muted.has(i);
    c.fillStyle = colorFor(i);
    c.globalAlpha = isMuted ? 0.2 : 1;
    for (const note of t.notes) {
      const x = note.time * PX_PER_SEC;
      const w = Math.max(1, note.duration * PX_PER_SEC);
      c.fillRect(x, i * ROW_HEIGHT + ROW_GAP, w, noteH);
    }
    c.globalAlpha = 1;
  }

  ctx.cssW = cssW;
}

// Public: (re)build labels + canvas for a fresh MIDI. Call once per
// load. onMuteToggle(trackIdx, channel, muted) fires when a label dot
// is clicked — caller wires it to backend.setChannelMuted.
export function init(
  root,
  midi,
  {
    onMuteToggle,
  } = /** @type {{ onMuteToggle?: (trackIdx: number, channel: number, muted: boolean) => void }} */ ({}),
) {
  if (!root || !midi) return;
  const els = findEls(root);
  if (!els.labels || !els.scroll || !els.canvas) return;
  const tracks = activeTracks(midi);
  const ctx = {
    root,
    midi,
    tracks,
    labels: els.labels,
    scroll: els.scroll,
    canvas: els.canvas,
    playhead: els.playhead,
    muted: new Set(),
    catChannels: new Set(),
    onMuteToggle,
    cssW: 0,
  };
  state.set(root, ctx);
  buildLabels(els.labels, tracks, ctx);
  renderCanvas(ctx);
  els.scroll.scrollLeft = 0;
  els.scroll.scrollTop = 0;
  // Mirror the scroll pane's vertical scroll onto the labels column.
  // Bound once per root — re-init for a new MIDI rebuilds the inner
  // wrapper but the listener resolves ctx fresh via the WeakMap.
  if (!els.scroll.dataset.labelsSyncBound) {
    els.scroll.dataset.labelsSyncBound = "1";
    els.scroll.addEventListener("scroll", () => {
      const c = state.get(root);
      if (c?.labelsInner) c.labelsInner.style.transform = `translateY(${-els.scroll.scrollTop}px)`;
    });
  }
  positionPlayhead(ctx);
}

// Place the playhead overlay at PLAYHEAD_FRAC across the scroll pane.
// Done from JS (not pure CSS) so it tracks the scroll pane's actual
// width including subsequent resizes.
function positionPlayhead(ctx) {
  if (!ctx.playhead || !ctx.scroll) return;
  const x = ctx.scroll.clientWidth * PLAYHEAD_FRAC;
  // Playhead is sibling to scroll in the panel body; offset by the
  // scroll pane's own left coordinate so it sits inside the scroll
  // pane's viewport visually.
  ctx.playhead.style.left = ctx.scroll.offsetLeft + x + "px";
}

// Public: per-frame tick. Snaps scrollLeft so the playhead aligns
// with currentSec. Cheap — no canvas redraw on the hot path.
export function tick(root, currentSec) {
  const ctx = state.get(root);
  if (!ctx || !ctx.scroll) return;
  positionPlayhead(ctx);
  const playheadX = ctx.scroll.clientWidth * PLAYHEAD_FRAC;
  const target = Math.max(0, currentSec * PX_PER_SEC - playheadX);
  ctx.scroll.scrollLeft = target;
}

// Public: drop the cache + clear mute state. Used when a new MIDI
// loads — init() is what actually rebuilds.
export function resetMutes(root) {
  const ctx = state.get(root);
  if (ctx) ctx.muted.clear();
}

export function invalidate(root) {
  if (root) state.delete(root);
}
