# Click-pulse experiments

History of click-feedback iterations explored on the desktop background grid. Each section is self-contained and can be dropped back into `js/canvas-grid.js` to restore that variant. The current state of `main` is the **original cross-shaped pulse** (the bottom of this doc); everything above it is shelved.

The constants in each section sit alongside the existing `TRAIL_LIFE` / `HOVER_ALPHA` constants near the top of the file. The render block goes inside `draw(now)`, in the order specified per variant. The shared pulses array + click handler is at the bottom of each section.

---

## Variant 7 — Geometric warp + per-cell color tint (last attempted)

Grid lines literally bend toward the click and ripple outward as a damped wave. Each grid line is subdivided into 5-px segments inside the warp bbox; each vertex gets a radial displacement from a damped wave field. Cells inside the bbox are also tinted with the hover-highlight accent color, with alpha proportional to the per-cell warp magnitude — so color flows exactly with the visible bend (never extends past it).

**Why shelved:** still didn't feel right. Color flow felt like it extended past the visible ripple even when tied to warp magnitude, and the multi-oscillation wave equation produced more rings than wanted.

### Constants

```js
const PULSE_LIFE = 750;             // ms — total time until the wave is removed
const PULSE_SPEED_PX = 0.7;         // px/ms — wavefront propagation speed
const PULSE_PERIOD_MS = 700;        // ms — one full inward→outward oscillation
const PULSE_AMP_PX = 9;             // px — max radial displacement at the click moment
const PULSE_TAU_MS = 340;           // ms — temporal amplitude decay constant
const PULSE_FALLOFF_PX = 220;       // px — spatial amplitude decay constant
const PULSE_REACH_PX = 360;         // px — bbox cutoff outside which displacement is negligible
const PULSE_SUBDIV_PX = 5;          // px — grid-line vertex spacing inside the warped region
const PULSE_TINT_ALPHA = 0.18;      // matches HOVER_ALPHA — same accent tint as hover highlight
const PULSE_TINT_FLOOR_PX = 1.0;    // px — cells with sub-this warp magnitude get no tint
```

### Click handler

```js
window.addEventListener('click', (e) => {
  pulses.push({
    x: e.clientX,
    y: e.clientY,
    time: performance.now(),
  });
});
```

### Draw block (replaces the original "Grid lines" + "Click pulses" sections)

```js
// Prune expired pulses before evaluating the warp field.
for (let i = pulses.length - 1; i >= 0; i--) {
  if (now - pulses[i].time > PULSE_LIFE) pulses.splice(i, 1);
}

// Damped-wave displacement at (px, py). Sums contributions from every
// active pulse; each pulse pulls points radially toward its center on
// the first half-cycle (press), pushes them outward on the second
// (spring), oscillates a few times, and decays in space + time.
function warpField(px, py) {
  let wx = 0, wy = 0;
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    const age = now - p.time;
    const dx = px - p.x;
    const dy = py - p.y;
    const distSq = dx * dx + dy * dy;
    if (distSq > PULSE_REACH_PX * PULSE_REACH_PX) continue;
    const dist = Math.sqrt(distSq);
    const wavefront = age * PULSE_SPEED_PX;
    if (dist > wavefront) continue;
    const localT = age - dist / PULSE_SPEED_PX;
    const omega = (2 * Math.PI) / PULSE_PERIOD_MS;
    const osc = Math.cos(omega * localT);
    const timeDecay = Math.exp(-localT / PULSE_TAU_MS);
    const spatialDecay = Math.exp(-dist / PULSE_FALLOFF_PX);
    const amp = -PULSE_AMP_PX * osc * timeDecay * spatialDecay;
    if (dist > 0.5) {
      const inv = 1 / dist;
      wx += amp * dx * inv;
      wy += amp * dy * inv;
    }
  }
  return [wx, wy];
}

// BBox of all active pulses' reach. Outside this box the grid is drawn as
// straight lines (fast path); inside, lines are subdivided and warped.
let warpActive = pulses.length > 0;
let wxMin = 0, wxMax = 0, wyMin = 0, wyMax = 0;
if (warpActive) {
  wxMin = wyMin = Infinity;
  wxMax = wyMax = -Infinity;
  for (const p of pulses) {
    if (p.x - PULSE_REACH_PX < wxMin) wxMin = p.x - PULSE_REACH_PX;
    if (p.x + PULSE_REACH_PX > wxMax) wxMax = p.x + PULSE_REACH_PX;
    if (p.y - PULSE_REACH_PX < wyMin) wyMin = p.y - PULSE_REACH_PX;
    if (p.y + PULSE_REACH_PX > wyMax) wyMax = p.y + PULSE_REACH_PX;
  }
}

// Color ripple — tint each cell by its actual per-cell warp magnitude.
// Color is a direct function of the ripple: same warpField call as the
// grid lines, so any cell where the line bends visibly also gets a tint,
// and cells with no warp get no color.
if (warpActive) {
  const cxMin = Math.max(0, Math.floor(wxMin / CELL));
  const cxMax = Math.min(cols, Math.ceil(wxMax / CELL));
  const cyMin = Math.max(0, Math.floor((wyMin - oY) / CELL));
  const cyMax = Math.min(rows, Math.ceil((wyMax - oY) / CELL));
  for (let cy = cyMin; cy < cyMax; cy++) {
    const yCenter = cy * CELL + oY + CELL / 2;
    for (let cx = cxMin; cx < cxMax; cx++) {
      const xCenter = cx * CELL + CELL / 2;
      const [wx, wy] = warpField(xCenter, yCenter);
      const mag = Math.sqrt(wx * wx + wy * wy);
      if (mag < PULSE_TINT_FLOOR_PX) continue;
      const intensity = Math.min(1, mag / PULSE_AMP_PX);
      ctx.fillStyle = rgba(c.fill, PULSE_TINT_ALPHA * intensity);
      ctx.fillRect(cx * CELL, cy * CELL + oY, CELL, CELL);
    }
  }
}

// Grid lines. Straight everywhere a pulse can't reach; subdivided into
// PULSE_SUBDIV_PX-px segments inside the warp bbox, each vertex shifted
// by warpField. Both directions go into one path → one stroke call.
ctx.strokeStyle = rgba(c.minor, c.minorA);
ctx.lineWidth = 0.5;
ctx.beginPath();
// Vertical lines
for (let cxi = 0; cxi <= cols; cxi++) {
  const x = cxi * CELL + 0.5;
  if (!warpActive || x < wxMin || x > wxMax) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    continue;
  }
  const yEnter = Math.max(0, wyMin);
  const yExit = Math.min(H, wyMax);
  ctx.moveTo(x, 0);
  ctx.lineTo(x, yEnter);
  let y = yEnter;
  while (y < yExit) {
    const [wx, wy] = warpField(x, y);
    ctx.lineTo(x + wx, y + wy);
    y += PULSE_SUBDIV_PX;
  }
  const [wxE, wyE] = warpField(x, yExit);
  ctx.lineTo(x + wxE, yExit + wyE);
  ctx.lineTo(x, yExit);
  ctx.lineTo(x, H);
}
// Horizontal lines (analogous to vertical)
for (let cyi = 0; cyi <= rows + 1; cyi++) {
  const y = cyi * CELL + oY + 0.5;
  if (!warpActive || y < wyMin || y > wyMax) {
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    continue;
  }
  const xEnter = Math.max(0, wxMin);
  const xExit = Math.min(W, wxMax);
  ctx.moveTo(0, y);
  ctx.lineTo(xEnter, y);
  let x = xEnter;
  while (x < xExit) {
    const [wx, wy] = warpField(x, y);
    ctx.lineTo(x + wx, y + wy);
    x += PULSE_SUBDIV_PX;
  }
  const [wxE, wyE] = warpField(xExit, y);
  ctx.lineTo(xExit + wxE, y + wyE);
  ctx.lineTo(xExit, y);
  ctx.lineTo(W, y);
}
ctx.stroke();
```

### How the wave works

For each cell `(px, py)` and pulse at `(p.x, p.y, p.time)`:

- `dist` = pixel distance from pulse center
- `wavefront = age * PULSE_SPEED_PX` — cells outside the wavefront haven't been disturbed yet (causality gives the ripple a visible expansion)
- `localT = age - dist / PULSE_SPEED_PX` — time since wavefront arrived at this cell
- `osc = cos(omega * localT)` — oscillating between +1 (press, inward) and −1 (lift, outward)
- `amp = -PULSE_AMP_PX * osc * exp(-localT/τ) * exp(-dist/falloff)` — the sign flip means t=0 is an inward press
- Radial displacement: `amp * (dx/dist, dy/dist)` — adds to `(wx, wy)`

The per-cell warp magnitude `sqrt(wx² + wy²)` drives the color alpha (capped at `PULSE_TINT_ALPHA`).

---

## Variant 6 — Press-and-spring depression (color only, no warp)

Just colors. Clicking shows a circular depression (3 shades of darker-than-bg cells with cosine-bell radial falloff) that springs back. No wave, no oscillation.

**Why shelved:** user wanted a propagating ripple, not a localized press.

### Constants
```js
const PULSE_LIFE = 420;           // total press → spring-back duration
const PULSE_PEAK = 0.28;          // t at which depression hits max depth
const PULSE_RADIUS = 6;           // cells — extent of the depression's bowl
```

### Theme additions

```js
light: {
  pulse: [[218, 226, 238], [200, 212, 228], [178, 192, 215]], // shallow → deep
},
dark: {
  pulse: [[18, 28, 48], [32, 50, 80], [55, 82, 130]], // bg is near-black, so go lighter
},
```

### Draw block (after grid lines, replacing the original click-pulse block)

```js
const shades = c.pulse;
const shadeRgb = shades.map(s => `rgb(${s[0]},${s[1]},${s[2]})`);
for (let i = pulses.length - 1; i >= 0; i--) {
  const p = pulses[i];
  const age = now - p.time;
  if (age > PULSE_LIFE) { pulses.splice(i, 1); continue; }
  const t = age / PULSE_LIFE;
  let amp;
  if (t < PULSE_PEAK) {
    const u = t / PULSE_PEAK;
    amp = u * u;                  // quadratic press-in
  } else {
    const u = (t - PULSE_PEAK) / (1 - PULSE_PEAK);
    amp = 1 - u * u;              // quadratic spring-back
  }
  const yMin = Math.max(0, p.row - PULSE_RADIUS);
  const yMax = Math.min(rows, p.row + PULSE_RADIUS + 1);
  const xMin = Math.max(0, p.col - PULSE_RADIUS);
  const xMax = Math.min(cols, p.col + PULSE_RADIUS + 1);
  for (let y = yMin; y < yMax; y++) {
    const dy = y - p.row;
    for (let x = xMin; x < xMax; x++) {
      const dx = x - p.col;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > PULSE_RADIUS) continue;
      // Cosine bell — smooth bowl shape, not a sharp edge.
      const radial = 0.5 * (1 + Math.cos(Math.PI * dist / PULSE_RADIUS));
      const intensity = amp * radial;
      let idx;
      if (intensity > 0.6)      idx = 2;
      else if (intensity > 0.3) idx = 1;
      else if (intensity > 0.1) idx = 0;
      else continue;
      ctx.fillStyle = shadeRgb[idx];
      ctx.fillRect(x * CELL, y * CELL + oY, CELL, CELL);
    }
  }
}
```

(Pulse uses `{col, row, time}` like the original — same click handler as `main`.)

---

## Variant 5 — Discrete 3-shade wave ring (subtle, no overlay)

Ring of cells expanding outward; cells take one of three solid colors close to bg, picked by offset from the ring crest. Reads as a subtle embossed wave.

### Constants
```js
const PULSE_LIFE = 1100;
const PULSE_SPEED = 0.055;
const PULSE_BAND = 2.5;
```

### Theme addition

```js
light: { pulse: [[220, 228, 240], [205, 217, 234], [185, 202, 226]] },
dark:  { pulse: [[14, 24, 42], [25, 42, 70], [45, 70, 115]] },
```

### Draw block
```js
const shades = c.pulse;
const shadeRgb = shades.map(s => `rgb(${s[0]},${s[1]},${s[2]})`);
for (let i = pulses.length - 1; i >= 0; i--) {
  const p = pulses[i];
  const age = now - p.time;
  if (age > PULSE_LIFE) { pulses.splice(i, 1); continue; }
  const radius = age * PULSE_SPEED;
  const fade = 1 - (age / PULSE_LIFE);
  const rMax = Math.ceil(radius + PULSE_BAND);
  const yMin = Math.max(0, p.row - rMax);
  const yMax = Math.min(rows, p.row + rMax + 1);
  const xMin = Math.max(0, p.col - rMax);
  const xMax = Math.min(cols, p.col + rMax + 1);
  for (let y = yMin; y < yMax; y++) {
    const dy = y - p.row;
    for (let x = xMin; x < xMax; x++) {
      const dx = x - p.col;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const offsetAbs = Math.abs(dist - radius);
      if (offsetAbs > PULSE_BAND) continue;
      const h = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      if (h / 0xFFFFFFFF > fade) continue;   // dither dissolve
      let idx;
      if (offsetAbs < 0.7)      idx = 2;
      else if (offsetAbs < 1.6) idx = 1;
      else                       idx = 0;
      ctx.fillStyle = shadeRgb[idx];
      ctx.fillRect(x * CELL, y * CELL + oY, CELL, CELL);
    }
  }
}
```

---

## Variant 4 — Pixel ring with dither dissolve (binary)

Ring band of fully-opaque cells expanding outward; a deterministic per-cell hash decides whether each cell drops out as the ring ages, producing a pixel-dissolve fade rather than alpha-fade.

### Constants
```js
const PULSE_LIFE = 1100;
const PULSE_SPEED = 0.055;
const PULSE_RING_THICKNESS = 0.9;
```

### Draw block
```js
ctx.fillStyle = rgba(c.fill, 1);
for (let i = pulses.length - 1; i >= 0; i--) {
  const p = pulses[i];
  const age = now - p.time;
  if (age > PULSE_LIFE) { pulses.splice(i, 1); continue; }
  const radius = age * PULSE_SPEED;
  const fade = 1 - (age / PULSE_LIFE);
  const rMax = Math.ceil(radius + PULSE_RING_THICKNESS);
  const yMin = Math.max(0, p.row - rMax);
  const yMax = Math.min(rows, p.row + rMax + 1);
  const xMin = Math.max(0, p.col - rMax);
  const xMax = Math.min(cols, p.col + rMax + 1);
  for (let y = yMin; y < yMax; y++) {
    const dy = y - p.row;
    for (let x = xMin; x < xMax; x++) {
      const dx = x - p.col;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(dist - radius) > PULSE_RING_THICKNESS) continue;
      const h = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      if (h / 0xFFFFFFFF > fade) continue;
      ctx.fillRect(x * CELL, y * CELL + oY, CELL, CELL);
    }
  }
}
```

---

## Variant 3 — Concentric ring with feathered crest

Soft-feathered ring (cells get alpha based on offset from ring crest). Earliest ripple attempt before going pixel-discrete.

### Constants
```js
const PULSE_LIFE = 1100;
const PULSE_SPEED = 0.055;
const PULSE_RING_THICKNESS = 2.4;
```

### Draw block
```js
for (let i = pulses.length - 1; i >= 0; i--) {
  const p = pulses[i];
  const age = now - p.time;
  if (age > PULSE_LIFE) { pulses.splice(i, 1); continue; }
  const radius = age * PULSE_SPEED;
  const fade = 1 - (age / PULSE_LIFE);
  const fadeSq = fade * fade;
  const rMax = Math.ceil(radius + PULSE_RING_THICKNESS);
  const yMin = Math.max(0, p.row - rMax);
  const yMax = Math.min(rows, p.row + rMax + 1);
  const xMin = Math.max(0, p.col - rMax);
  const xMax = Math.min(cols, p.col + rMax + 1);
  for (let y = yMin; y < yMax; y++) {
    const dy = y - p.row;
    for (let x = xMin; x < xMax; x++) {
      const dx = x - p.col;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const offset = Math.abs(dist - radius);
      if (offset > PULSE_RING_THICKNESS) continue;
      const ring = 1 - offset / PULSE_RING_THICKNESS;
      const a = 0.18 * ring * fadeSq;
      ctx.fillStyle = rgba(c.fill, a);
      ctx.fillRect(x * CELL, y * CELL + oY, CELL, CELL);
    }
  }
}
```

---

## Variant 1 (= current main) — Cross-line pulse

Lines of cells along the horizontal/vertical from the click, fading outward + over time. Doesn't draw a ring at all — just two perpendicular fading lines.

### Constants
```js
const PULSE_LIFE = 1000;
const PULSE_SPEED = 0.3;
```

### Draw block (sits AFTER the grid lines in `draw()`)
```js
for (let i = pulses.length - 1; i >= 0; i--) {
  const p = pulses[i];
  const age = now - p.time;
  if (age > PULSE_LIFE) { pulses.splice(i, 1); continue; }
  const reach = age * PULSE_SPEED;
  const fade = 1 - (age / PULSE_LIFE);
  const fadeSq = fade * fade;
  // Horizontal
  for (let x = 0; x < cols; x++) {
    const dist = Math.abs(x - p.col);
    if (dist > reach) continue;
    const falloff = 1 - dist / Math.max(reach, 1);
    const a = 0.06 * falloff * fadeSq;
    ctx.fillStyle = rgba(c.fill, a);
    ctx.fillRect(x * CELL, p.row * CELL + oY, CELL, CELL);
  }
  // Vertical
  for (let y = 0; y < rows + 1; y++) {
    const dist = Math.abs(y - p.row);
    if (dist > reach) continue;
    const falloff = 1 - dist / Math.max(reach, 1);
    const a = 0.06 * falloff * fadeSq;
    ctx.fillStyle = rgba(c.fill, a);
    ctx.fillRect(p.col * CELL, y * CELL + oY, CELL, CELL);
  }
}
```

### Click handler

```js
window.addEventListener('click', (e) => {
  const scrollOY = window.scrollY % CELL;
  pulses.push({
    col: Math.floor(e.clientX / CELL),
    row: Math.floor((e.clientY + scrollOY) / CELL),
    time: performance.now()
  });
});
```

---

## Feedback summary (so we know what to NOT do next time)

- **Ring expanding outward** → felt like "overlay", wanted pixel-discrete behavior
- **Multi-shade discrete ring** → too subtle, no depth
- **Press-and-spring (no ripple)** → missing the propagation; wanted a ripple
- **Damped wave (color only)** → couldn't capture "warp"; wanted geometric distortion
- **Damped wave warp + color** → too many oscillations, color extending past visible ripple
- **Per-cell warp magnitude → tint** → still felt off; specifics TBD

Plausible next-time directions:

- Single propagating pulse (one bump, no oscillation) instead of damped wave equation
- Color tint as a true *ring* tracking the wavefront crest, not a disc behind it
- Test on actual hardware — some of the issue may be that the wave looks different on a high-DPI display vs. mental model
