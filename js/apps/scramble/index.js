// Click-to-scramble effect for the /dev/codebutler watermark. Each character
// scrambles through random glyphs for a fixed duration, with start delays
// distributed along an easeOutCubic curve so the wave packs tightly at the
// front and trails out at the end. Per-char tick interval grows over the
// run (slot-machine deceleration), and a brief accent-color flash marks
// each settle so the wave reads as a moving highlight.
//
// Kdam Thmor Pro is proportional, so each cell is pinned to its original
// glyph's width and given a per-cell pool of pool-glyphs that fit within
// that width — guarantees scramble glyphs never overflow into neighbors.

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/<>!@#$%^&*';
const SCRAMBLE_MS = 600;
const WAVE_MS = 700;
const TICK_START_MS = 18;
const TICK_END_MS = 70;
const WIDTH_TOLERANCE = 0.5; // px of slack when filtering the pool

const STYLE_ID = 'cb-scramble-style';

export function initScramble() {
  injectStyle();
  document.querySelectorAll('h1.grid-highlight').forEach(setup);
}

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    @keyframes cb-scramble-flash {
      0%   { color: rgb(var(--c-accent) / 1); text-shadow: 0 0 8px rgb(var(--c-accent) / 0.6); }
      100% { color: inherit; text-shadow: none; }
    }
    .cb-scramble-settle { animation: cb-scramble-flash 480ms ease-out; }
  `;
  document.head.appendChild(style);
}

function setup(el) {
  const text = el.textContent;
  el.textContent = '';
  const probe = document.createElement('span');
  probe.style.cssText = 'visibility:hidden;display:inline-block';
  el.appendChild(probe);

  // Measure each pool glyph once so we can build per-cell pools.
  const poolWidths = new Map();
  for (const ch of GLYPHS) {
    probe.textContent = ch;
    poolWidths.set(ch, probe.getBoundingClientRect().width);
  }

  const spans = [...text].map((ch) => {
    probe.textContent = ch;
    const w = probe.getBoundingClientRect().width;
    const span = document.createElement('span');
    span.textContent = ch;
    span.dataset.orig = ch;
    span.style.cssText = `display:inline-block;width:${w}px;text-align:center`;
    if (ch.trim()) {
      const pool = [...GLYPHS].filter((g) => poolWidths.get(g) <= w + WIDTH_TOLERANCE);
      // Fall back to the original char if nothing in the pool fits this cell.
      span._pool = pool.length ? pool : [ch];
    }
    el.appendChild(span);
    return span;
  });
  probe.remove();

  let running = false;
  el.style.cursor = 'pointer';
  el.addEventListener('click', () => {
    if (running) return;
    running = true;
    scramble(spans).then(() => { running = false; });
  });
}

function scramble(spans) {
  const n = spans.length;
  return new Promise((resolve) => {
    let finished = 0;
    const done = () => { if (++finished === n) resolve(); };

    spans.forEach((span, i) => {
      const orig = span.dataset.orig;
      if (!orig.trim()) { done(); return; }
      const pool = span._pool;

      const t = n === 1 ? 0 : i / (n - 1);
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
      const delay = eased * WAVE_MS;

      setTimeout(() => {
        const start = performance.now();
        let last = 0;
        const step = (now) => {
          const elapsed = now - start;
          if (elapsed >= SCRAMBLE_MS) {
            span.textContent = orig;
            // Restart the flash animation by toggling the class off then on
            // across a reflow — same-class reassignment alone won't replay.
            span.classList.remove('cb-scramble-settle');
            void span.offsetWidth;
            span.classList.add('cb-scramble-settle');
            done();
            return;
          }
          const progress = elapsed / SCRAMBLE_MS;
          const tickInterval = TICK_START_MS + (TICK_END_MS - TICK_START_MS) * progress;
          if (now - last >= tickInterval) {
            span.textContent = pool[(Math.random() * pool.length) | 0];
            last = now;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }, delay);
    });
  });
}
