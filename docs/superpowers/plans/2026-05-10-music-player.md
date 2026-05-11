# Music Player Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Music folder window with MIDI files that open a Winamp-style Player window with playback controls and toggleable visualization (spectrum bars / oscilloscope).

**Architecture:** Music folder is a new schematic window with file-tiles for each MIDI file in `music/`. Clicking a tile opens (or focuses) a single shared Player schematic window. Tone.js + @tonejs/midi load MIDI and play through Tone's PolySynth/Transport. A `Tone.Analyser` (FFT + waveform) feeds a `<canvas>` that draws either spectrum bars or oscilloscope, toggleable.

**Tech Stack:** Vanilla HTML/CSS/JS (one file `index.html`), Tone.js v15 from CDN, `@tonejs/midi` from CDN, `<canvas>` 2D for visualization.

---

## File Structure

- **Create:** `music/` — directory for MIDI files (user will provide `.mid` files)
- **Modify:** `index.html` — add Music window, Player window, JS player engine, CSS

All work happens in one file (`index.html`) plus new MIDI assets. No external JS files.

---

## Task 1: Set up music folder and a placeholder MIDI

Add directory and a sample MIDI for testing during development.

**Files:**
- Create: `music/` directory
- Modify: `index.html` (after Task 2)

- [ ] **Step 1: Create the music directory**

```bash
mkdir -p /Users/eric/Code/grid/music
```

- [ ] **Step 2: Download a public-domain test MIDI (Bach Invention No. 1)**

```bash
curl -sL "https://bitmidi.com/uploads/14947.mid" -o /Users/eric/Code/grid/music/bach-invention-1.mid
file /Users/eric/Code/grid/music/bach-invention-1.mid
```

Expected: file output contains "Standard MIDI" or similar.

If the download fails, generate a tiny placeholder MIDI inline (or skip - user will provide real files later). The structure must support the case where the folder has zero files at first; the Music window should still render.

- [ ] **Step 3: Commit**

```bash
cd /Users/eric/Code/grid && git add music && git commit -m "feat(music): add music directory with test MIDI"
```

---

## Task 2: Load Tone.js and @tonejs/midi from CDN

These libraries handle MIDI parsing and audio playback.

**Files:**
- Modify: `index.html` (head section, near other Google Fonts links)

- [ ] **Step 1: Add CDN scripts to `<head>`**

Find the existing `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` line. Add immediately after the Google Fonts `<link>`:

```html
<script src="https://unpkg.com/tone@15.0.4/build/Tone.js"></script>
<script src="https://unpkg.com/@tonejs/midi@2.0.28/build/Midi.js"></script>
```

These are intentionally loaded synchronously so they're available before the inline `<script>` at the bottom of `<body>` runs.

- [ ] **Step 2: Verify libraries load**

Open the page in a browser. Open the JS console and run:

```js
typeof Tone; // "object"
typeof Midi;  // "function"
```

Both should be defined.

- [ ] **Step 3: Commit**

```bash
git add index.html && git commit -m "feat(music): load Tone.js and @tonejs/midi from CDN"
```

---

## Task 3: Add the Music folder window

A new schematic window with file-tiles. Initially minimized (dock icon visible).

**Files:**
- Modify: `index.html` — HTML body (add window markup), JS dock layout array

- [ ] **Step 1: Add Music window markup after the Contact window**

Find the Contact window block (search for `data-min-id="min-contact"`). After its closing `</div></div>` (end of the Contact schematic), add:

```html
  <div class="schematic fade-in grid-highlight minimized" title="Music" data-min-id="dock-music">
    <div class="schematic-titlebar">
      <div class="schematic-close" onclick="minimizeWindow(this)"></div>
      <span class="schematic-title">MUSIC</span>
      <div class="schematic-collapse" onclick="toggleCollapse(this)"></div>
    </div>
    <div class="schematic-body">
      <div class="file-grid" id="music-grid">
        <!-- MIDI tiles inserted dynamically -->
      </div>
      <div class="schematic-statusbar" id="music-statusbar">0 items</div>
    </div>
  </div>
```

- [ ] **Step 2: Add 'Music' to the dock order array**

Find the JS line:

```js
const dockOrder = ['About', 'Work', 'Projects', 'Timeline', 'Contact'];
```

Replace with:

```js
const dockOrder = ['About', 'Work', 'Projects', 'Timeline', 'Music', 'Contact'];
```

- [ ] **Step 3: Reload page, verify Music dock icon appears**

Open the page. The dock should show a Music slot (with no window since it's empty). Click the Music dock icon — an empty Music window should restore with `0 items` in the statusbar.

- [ ] **Step 4: Commit**

```bash
git add index.html && git commit -m "feat(music): add Music schematic window"
```

---

## Task 4: Populate Music window with MIDI file tiles dynamically

List MIDI files and render them as file-tiles. Since the page has no backend, we'll hardcode a manifest (an array of `{ file, title }` entries) that the user can add to.

**Files:**
- Modify: `index.html` — JS section near other init code

- [ ] **Step 1: Add a MIDI manifest and population function**

In the `<script>` section near the dock-icon setup (after the `dockOrder.forEach(...)` block), add this code. Build tiles with DOM methods (createElement / appendChild / textContent / setAttribute) — never use HTML string injection for content that will hold the title text:

```js
// MIDI manifest - add entries here as files are added to /music
const MIDI_FILES = [
  { file: 'bach-invention-1.mid', title: 'Bach · Invention No. 1' },
];

function populateMusicGrid() {
  const grid = document.getElementById('music-grid');
  const statusbar = document.getElementById('music-statusbar');
  if (!grid || !statusbar) return;
  while (grid.firstChild) grid.removeChild(grid.firstChild);
  MIDI_FILES.forEach(item => {
    const a = document.createElement('a');
    a.className = 'file-tile';
    a.href = '#';
    a.addEventListener('click', (e) => { e.preventDefault(); openPlayer(item); });

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'file-tile-img');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1');
    path.setAttribute('stroke-linecap', 'square');
    path.setAttribute('d', 'M6 3v8M11 4v7M6 3l5 1M6 11a1.5 1.5 0 1 1-1.5-1.5 1.5 1.5 0 0 1 1.5 1.5zM11 11a1.5 1.5 0 1 1-1.5-1.5 1.5 1.5 0 0 1 1.5 1.5z');
    svg.appendChild(path);
    a.appendChild(svg);

    const label = document.createElement('span');
    label.className = 'file-tile-label';
    label.textContent = item.title;
    a.appendChild(label);

    grid.appendChild(a);
  });
  statusbar.textContent = MIDI_FILES.length + ' item' + (MIDI_FILES.length === 1 ? '' : 's');
}

// Stub for now - implemented in Task 6
function openPlayer(item) {
  console.log('Open player for', item);
}

populateMusicGrid();
```

- [ ] **Step 2: Reload, verify the Music folder shows a Bach file-tile**

Open Music window. Should see one tile labeled "Bach · Invention No. 1" with a musical-note SVG icon. Status bar should show `1 item`. Clicking the tile logs to console.

- [ ] **Step 3: Move populateMusicGrid() to run BEFORE the file-tile-img wrap script**

The existing icon-wrapping script (`document.querySelectorAll('.file-tile-img').forEach(img => { ... })`) runs once at page load. Music tiles are added later, so they won't have the mono/lit overlay treatment. Move `populateMusicGrid();` to BEFORE that `document.querySelectorAll('.file-tile-img').forEach(...)` block.

- [ ] **Step 4: Reload, verify icon has proper mono/lit treatment**

The MIDI tile icon should now respect inactive-window mono filter and hover-lighten effect like other file-tiles.

- [ ] **Step 5: Commit**

```bash
git add index.html && git commit -m "feat(music): populate Music folder with MIDI tiles"
```

---

## Task 5: Add the Player schematic window markup

Player is a new schematic window that's minimized by default. Contains: title display, transport controls (play/pause/stop), seek bar, visualization canvas, viz mode toggle.

**Files:**
- Modify: `index.html` — body markup, dockOrder array, CSS

- [ ] **Step 1: Add Player window markup after Music window**

Right after the Music window's closing `</div>` (end of `<div class="schematic ... title="Music">`), add this static HTML (no dynamic content, all text is hardcoded literal):

```html
  <div class="schematic fade-in grid-highlight minimized" title="Player" data-min-id="dock-player">
    <div class="schematic-titlebar">
      <div class="schematic-close" onclick="minimizeWindow(this)"></div>
      <span class="schematic-title">PLAYER</span>
      <div class="schematic-collapse" onclick="toggleCollapse(this)"></div>
    </div>
    <div class="schematic-body">
      <div class="player-body">
        <div class="player-now-playing" id="player-now-playing">— No file —</div>
        <canvas id="player-viz" class="player-viz" width="320" height="120"></canvas>
        <div class="player-progress" id="player-progress">
          <div class="player-progress-fill" id="player-progress-fill"></div>
        </div>
        <div class="player-time"><span id="player-time-cur">0:00</span><span id="player-time-tot">0:00</span></div>
        <div class="player-controls">
          <button class="player-btn" id="player-play" onclick="playerPlay()" title="Play">▶</button>
          <button class="player-btn" id="player-pause" onclick="playerPause()" title="Pause" style="display:none">II</button>
          <button class="player-btn" id="player-stop" onclick="playerStop()" title="Stop">■</button>
          <button class="player-btn player-viz-toggle" id="player-viz-mode" onclick="playerToggleViz()" title="Toggle visualization">BARS</button>
        </div>
      </div>
    </div>
  </div>
```

- [ ] **Step 2: Add 'Player' to dockOrder**

```js
const dockOrder = ['About', 'Work', 'Projects', 'Timeline', 'Music', 'Player', 'Contact'];
```

- [ ] **Step 3: Add Player CSS**

In the `<style>` block, near other window-specific styles (e.g., near `.file-grid`), add:

```css
  .player-body {
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 320px;
  }
  .player-now-playing {
    font-family: 'VT323', monospace;
    font-size: 16px;
    text-align: center;
    padding: 4px 8px;
    border: 1px solid;
  }
  .player-viz {
    display: block;
    width: 100%;
    height: 120px;
    border: 1px solid;
    image-rendering: pixelated;
  }
  .player-progress {
    height: 6px;
    border: 1px solid;
    position: relative;
    cursor: pointer;
  }
  .player-progress-fill {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 0%;
  }
  .player-time {
    display: flex;
    justify-content: space-between;
    font-family: 'VT323', monospace;
    font-size: 13px;
  }
  .player-controls {
    display: flex;
    gap: 6px;
    justify-content: center;
  }
  .player-btn {
    font-family: 'VT323', monospace;
    font-size: 16px;
    padding: 4px 12px;
    border: 1px solid;
    background: none;
    cursor: pointer;
    min-width: 36px;
  }
  .player-viz-toggle {
    margin-left: auto;
    font-size: 12px;
  }
  @media (prefers-color-scheme: light) {
    .player-now-playing { color: rgba(40, 60, 120, 0.8); border-color: rgba(40, 70, 140, 0.3); background: rgba(40, 70, 140, 0.04); }
    .player-viz { border-color: rgba(40, 70, 140, 0.4); background: rgba(40, 70, 140, 0.04); }
    .player-progress { border-color: rgba(40, 70, 140, 0.4); background: rgba(40, 70, 140, 0.04); }
    .player-progress-fill { background: rgba(40, 70, 140, 0.45); }
    .player-time { color: rgba(40, 60, 120, 0.55); }
    .player-btn { color: rgba(40, 60, 120, 0.8); border-color: rgba(40, 70, 140, 0.4); background: #f2f6fa; }
    .player-btn:hover { background: rgba(40, 70, 140, 0.1); }
  }
  @media (prefers-color-scheme: dark) {
    .player-now-playing { color: rgba(200, 225, 255, 0.95); border-color: rgba(120, 180, 255, 0.3); background: rgba(100, 170, 255, 0.05); }
    .player-viz { border-color: rgba(120, 180, 255, 0.4); background: rgba(100, 170, 255, 0.03); }
    .player-progress { border-color: rgba(120, 180, 255, 0.4); background: rgba(100, 170, 255, 0.03); }
    .player-progress-fill { background: rgba(140, 195, 255, 0.55); }
    .player-time { color: rgba(180, 215, 255, 0.85); }
    .player-btn { color: rgba(200, 225, 255, 0.95); border-color: rgba(120, 180, 255, 0.4); background: #151e2c; }
    .player-btn:hover { background: rgba(100, 170, 255, 0.1); }
  }
```

- [ ] **Step 4: Reload, verify Player dock icon appears**

The dock should show a Player slot. Clicking it should restore an empty Player window with placeholder text "— No file —", controls, and an empty viz canvas.

- [ ] **Step 5: Commit**

```bash
git add index.html && git commit -m "feat(music): add Player window structure and styling"
```

---

## Task 6: Wire up clicking a MIDI tile to open the Player

When the user clicks a MIDI tile, the Player window restores (with animation), the file's title appears in the now-playing area, and the file is loaded but not auto-played (user must click ▶).

**Files:**
- Modify: `index.html` — JS section (replace the stub `openPlayer` and add player engine state)

- [ ] **Step 1: Replace stub openPlayer with real implementation**

Find the stub:

```js
function openPlayer(item) {
  console.log('Open player for', item);
}
```

Replace with:

```js
// Player engine state (singleton)
const player = {
  midi: null,
  synth: null,
  analyserFFT: null,
  analyserWave: null,
  currentItem: null,
  playing: false,
  vizMode: 'bars', // 'bars' | 'wave'
  rafId: null,
  scheduled: false,
};

async function openPlayer(item) {
  // Restore the Player window with the standard restore animation
  const playerWin = document.querySelector('.schematic[title="Player"]');
  if (playerWin && playerWin.classList.contains('minimized')) {
    restoreWindow('dock-player');
  } else if (playerWin) {
    activateWindow(playerWin);
  }

  // If the same file is already loaded, leave it alone
  if (player.currentItem && player.currentItem.file === item.file) return;

  // Stop any current playback
  playerStop();

  player.currentItem = item;
  document.getElementById('player-now-playing').textContent = item.title;
  document.getElementById('player-time-cur').textContent = '0:00';
  document.getElementById('player-time-tot').textContent = '…';

  try {
    player.midi = await Midi.fromUrl('music/' + item.file);
    const duration = player.midi.duration;
    document.getElementById('player-time-tot').textContent = formatTime(duration);
  } catch (e) {
    document.getElementById('player-now-playing').textContent = 'Failed to load: ' + item.file;
    console.error(e);
  }
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// Stubs - implemented in Task 7
function playerPlay() {}
function playerPause() {}
function playerStop() {}
function playerToggleViz() {}
```

- [ ] **Step 2: Reload, click the Bach MIDI tile**

Expected: Player window restores with "Bach · Invention No. 1" displayed and total time shown (e.g., `1:23`). Console shows no errors. The play button doesn't do anything yet.

- [ ] **Step 3: Commit**

```bash
git add index.html && git commit -m "feat(music): wire MIDI tile click to open Player and load file"
```

---

## Task 7: Implement playback (play / pause / stop)

Use `Tone.Transport` for timing. Schedule all MIDI notes against the transport, then start/stop the transport. Pause leaves transport position intact for resume.

**Files:**
- Modify: `index.html` — JS player engine (replace stubs)

- [ ] **Step 1: Replace play/pause/stop stubs**

Find:

```js
function playerPlay() {}
function playerPause() {}
function playerStop() {}
function playerToggleViz() {}
```

Replace with:

```js
function ensureSynth() {
  if (player.synth) return;
  player.synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.01, decay: 0.2, sustain: 0.3, release: 0.4 },
  }).toDestination();
  // Lower volume - PolySynth can be loud
  player.synth.volume.value = -8;
}

function scheduleMidi() {
  if (!player.midi || !player.synth) return;
  Tone.Transport.cancel(); // clear any prior schedule
  player.midi.tracks.forEach(track => {
    track.notes.forEach(note => {
      Tone.Transport.schedule(time => {
        player.synth.triggerAttackRelease(note.name, note.duration, time, note.velocity);
      }, note.time);
    });
  });
  // Schedule a stop at end of track
  Tone.Transport.schedule(() => {
    playerStop();
  }, player.midi.duration + 0.1);
}

async function playerPlay() {
  if (!player.midi || player.playing) return;
  await Tone.start(); // unlock audio context on user gesture
  ensureSynth();
  if (Tone.Transport.seconds === 0 || !player.scheduled) {
    scheduleMidi();
    player.scheduled = true;
  }
  Tone.Transport.start();
  player.playing = true;
  document.getElementById('player-play').style.display = 'none';
  document.getElementById('player-pause').style.display = '';
  startVizLoop();
}

function playerPause() {
  if (!player.playing) return;
  Tone.Transport.pause();
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  // Visualization keeps running for a moment to let sound tail off
  setTimeout(stopVizLoop, 200);
}

function playerStop() {
  if (player.synth) player.synth.releaseAll();
  Tone.Transport.stop();
  Tone.Transport.cancel();
  player.scheduled = false;
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  document.getElementById('player-progress-fill').style.width = '0%';
  document.getElementById('player-time-cur').textContent = '0:00';
  stopVizLoop();
}

function startVizLoop() {} // implemented in Task 9
function stopVizLoop() {}  // implemented in Task 9

function playerToggleViz() {
  player.vizMode = player.vizMode === 'bars' ? 'wave' : 'bars';
  document.getElementById('player-viz-mode').textContent = player.vizMode === 'bars' ? 'BARS' : 'WAVE';
}
```

- [ ] **Step 2: Reload, click play on the Bach MIDI**

Expected: hear MIDI playback. Pause should pause; play should resume. Stop should stop and reset to 0:00.

Browser policy note: Audio requires a user gesture. `Tone.start()` is called inside the play button handler, so the click satisfies that. Console should show no errors.

- [ ] **Step 3: Commit**

```bash
git add index.html && git commit -m "feat(music): implement play, pause, stop with Tone.Transport"
```

---

## Task 8: Update the progress bar and current time during playback

Tone.Transport.seconds gives the current playback position. Update the progress fill width and the current time text on each animation frame while playing. Add seek-on-click.

**Files:**
- Modify: `index.html` — extend player engine

- [ ] **Step 1: Add a progress tick that runs while playing**

Add this just after `playerToggleViz`:

```js
let progressRafId = null;
function startProgressLoop() {
  if (progressRafId) return;
  const tick = () => {
    if (!player.playing || !player.midi) { progressRafId = null; return; }
    const cur = Tone.Transport.seconds;
    const dur = player.midi.duration;
    const pct = Math.min(100, (cur / dur) * 100);
    document.getElementById('player-progress-fill').style.width = pct + '%';
    document.getElementById('player-time-cur').textContent = formatTime(cur);
    progressRafId = requestAnimationFrame(tick);
  };
  progressRafId = requestAnimationFrame(tick);
}
function stopProgressLoop() {
  if (progressRafId) cancelAnimationFrame(progressRafId);
  progressRafId = null;
}
```

- [ ] **Step 2: Start/stop the progress loop with play/pause/stop**

In `playerPlay`, after `Tone.Transport.start();` add:

```js
startProgressLoop();
```

In `playerPause`, after setting `player.playing = false;` add:

```js
stopProgressLoop();
```

In `playerStop`, after setting `player.playing = false;` add:

```js
stopProgressLoop();
```

- [ ] **Step 3: Wire seek-on-click to the progress bar**

In the JS init area (near `populateMusicGrid()` call), add:

```js
document.getElementById('player-progress').addEventListener('click', (e) => {
  if (!player.midi) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const pct = (e.clientX - rect.left) / rect.width;
  const newSec = Math.max(0, Math.min(player.midi.duration, pct * player.midi.duration));
  // Stop and re-schedule from new position
  const wasPlaying = player.playing;
  if (player.synth) player.synth.releaseAll();
  Tone.Transport.stop();
  Tone.Transport.cancel();
  player.scheduled = false;
  Tone.Transport.seconds = newSec;
  document.getElementById('player-time-cur').textContent = formatTime(newSec);
  document.getElementById('player-progress-fill').style.width = (pct * 100) + '%';
  if (wasPlaying) {
    // Re-schedule remaining notes
    scheduleMidi();
    player.scheduled = true;
    Tone.Transport.start();
    player.playing = true;
  }
});
```

Note: `Tone.Transport.seconds = newSec` doesn't replay notes already scheduled before that time. The cancel+reschedule above handles it cleanly: it re-schedules ALL notes against the current transport time, and notes before `newSec` simply won't fire because the transport already advanced past them.

- [ ] **Step 4: Reload, verify progress and seek**

Click play. Progress fill should grow and current time should advance. Click anywhere on the progress bar to seek; playback should jump there if playing, or just move the playhead if paused.

- [ ] **Step 5: Commit**

```bash
git add index.html && git commit -m "feat(music): progress bar updates and seek-on-click"
```

---

## Task 9: Visualization — spectrum bars and oscilloscope

Connect a `Tone.Analyser` to the destination, read FFT (bars) and waveform (oscilloscope) values each frame, draw to canvas. Toggleable via the BARS/WAVE button. Style matches the blueprint palette.

**Files:**
- Modify: `index.html` — player engine (replace `startVizLoop` / `stopVizLoop` stubs)

- [ ] **Step 1: Create analysers and the visualization loop**

Find the stub functions:

```js
function startVizLoop() {}
function stopVizLoop() {}
```

Replace with:

```js
function ensureAnalysers() {
  if (player.analyserFFT) return;
  player.analyserFFT = new Tone.Analyser('fft', 128);
  player.analyserWave = new Tone.Analyser('waveform', 256);
  // Tap the master output so any audio (synth, future sources) is visible
  Tone.getDestination().connect(player.analyserFFT);
  Tone.getDestination().connect(player.analyserWave);
}

function vizDraw() {
  const canvas = document.getElementById('player-viz');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const fg = isDark ? 'rgba(140, 195, 255, 0.9)' : 'rgba(40, 70, 140, 0.85)';

  ctx.clearRect(0, 0, W, H);

  if (player.vizMode === 'bars') {
    const data = player.analyserFFT.getValue(); // dB from ~-100 to 0
    const n = data.length;
    const barW = Math.max(1, Math.floor(W / n) - 1);
    ctx.fillStyle = fg;
    for (let i = 0; i < n; i++) {
      // Map -100..0 dB to 0..1
      const v = Math.max(0, Math.min(1, (data[i] + 100) / 100));
      const barH = v * H;
      ctx.fillRect(i * (barW + 1), H - barH, barW, barH);
    }
  } else { // wave
    const data = player.analyserWave.getValue(); // -1..1
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * W;
      const y = (1 - (data[i] + 1) / 2) * H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function startVizLoop() {
  ensureAnalysers();
  if (player.rafId) return;
  const tick = () => {
    vizDraw();
    player.rafId = requestAnimationFrame(tick);
  };
  player.rafId = requestAnimationFrame(tick);
}
function stopVizLoop() {
  if (player.rafId) cancelAnimationFrame(player.rafId);
  player.rafId = null;
  // Clear the canvas so it doesn't show stale frames
  const canvas = document.getElementById('player-viz');
  if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}
```

- [ ] **Step 2: Reload, play MIDI, watch the viz**

Expected: with default `bars` mode, vertical bars grow/shrink with the music's frequency content. Click the BARS button to switch to waveform; should see an oscilloscope-style line tracing the waveform. Click again to switch back.

- [ ] **Step 3: Match canvas pixel ratio for crispness on HiDPI displays**

The current canvas is 320x120 logical pixels but on a retina display this is blurry. Update `ensureAnalysers` to also size the canvas:

```js
function ensureAnalysers() {
  if (player.analyserFFT) return;
  player.analyserFFT = new Tone.Analyser('fft', 128);
  player.analyserWave = new Tone.Analyser('waveform', 256);
  Tone.getDestination().connect(player.analyserFFT);
  Tone.getDestination().connect(player.analyserWave);

  // Size canvas for HiDPI
  const canvas = document.getElementById('player-viz');
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  canvas.getContext('2d').scale(dpr, dpr);
}
```

Then update `vizDraw` to use `canvas.clientWidth` / `canvas.clientHeight` (the CSS size) instead of `canvas.width` / `canvas.height` (the backing-store size):

```js
const W = canvas.clientWidth;
const H = canvas.clientHeight;
```

- [ ] **Step 4: Reload, verify visualization is crisp on HiDPI**

The bars / waveform should now appear sharp on Retina displays.

- [ ] **Step 5: Commit**

```bash
git add index.html && git commit -m "feat(music): spectrum bars and oscilloscope visualization"
```

---

## Task 10: Polish — initial state, layout, and dock icon label

- [ ] **Step 1: Position the Player window when restored**

In the `layoutWindows()` function, add a position for the Player. Find the existing `set('Music', ...)` line you may have added in Task 3 — if you didn't, the Music and Player windows will use their last inline-set position or default to (0,0). Add positions for both:

```js
set('Music', { left: leftLeft, top: P + 40, width: 360 });
set('Player', { left: midLeft, top: P + 280, width: 360 });
```

- [ ] **Step 2: Stop visualization and playback when Player is minimized**

This prevents wasting CPU on viz frames when the window is hidden. Find the `minimizeWindow` function. At the very top after the early-return guards, add:

```js
if (schematic.title === 'Player') {
  if (player.playing) playerPause();
  stopVizLoop();
}
```

- [ ] **Step 3: Verify behavior**

Open Player, play, minimize. The audio should pause and the viz loop should stop. Restore the Player from the dock and click play — playback should resume from where it paused.

- [ ] **Step 4: Commit**

```bash
git add index.html && git commit -m "feat(music): position Player, pause on minimize"
```

---

## Task 11: Verification pass

- [ ] **Step 1: Add a second MIDI file to test switching between tracks**

```bash
curl -sL "https://bitmidi.com/uploads/19928.mid" -o /Users/eric/Code/grid/music/moonlight-sonata.mid || echo "skip if download fails"
```

If the download succeeds, append to `MIDI_FILES`:

```js
{ file: 'moonlight-sonata.mid', title: 'Beethoven · Moonlight Sonata' },
```

- [ ] **Step 2: Test the full flow manually**

Open the page. Walk through:
1. Click Music dock icon → Music window opens with 2 tiles
2. Click Bach → Player opens, title shown, play works, bars visible
3. While Bach is playing, click WAVE → oscilloscope shows
4. Click Moonlight Sonata → Bach stops, Moonlight loads (title and duration update)
5. Play Moonlight → audio plays, viz reacts
6. Seek by clicking the progress bar → jumps and continues
7. Pause → audio stops, viz settles
8. Minimize Player → audio stops
9. Restore Player → state preserved, click Play to resume
10. Close Music window → re-opens via dock

- [ ] **Step 3: Commit final state**

```bash
git add music index.html && git commit -m "feat(music): add second MIDI for testing, verification pass"
```
