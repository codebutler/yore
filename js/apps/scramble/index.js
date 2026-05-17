// Click-to-scramble glyph effect. Wraps each character of the target
// element's text in a span; clicking the element scrambles every char
// through a random-glyph pool with an easeOutCubic wave + slot-machine
// deceleration, settling each cell back to its original character with
// a brief accent-color flash.
//
// Originally lived on the /dev/codebutler watermark; now powers the
// start menu's vertical sidebar. The scramble target may sit inside a
// rotated container, so width measurements use offsetWidth (layout-box
// width, transform-invariant) rather than getBoundingClientRect.
//
// Per-cell pools filter glyphs by width so scramble characters never
// overflow the original cell — required for proportional fonts; a
// harmless no-op for monospace.

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/<>!@#$%^&*';
const SCRAMBLE_MS = 600;
const WAVE_MS = 700;
const TICK_START_MS = 18;
const TICK_END_MS = 70;
const WIDTH_TOLERANCE = 1; // px of slack when filtering the pool

const STYLE_ID = 'cb-scramble-style';

export function setupScramble(el) {
  injectStyle();
  const text = el.textContent;
  el.textContent = '';
  const probe = document.createElement('span');
  probe.style.cssText = 'visibility:hidden;display:inline-block';
  el.appendChild(probe);

  // Measure each pool glyph once so we can build per-cell pools.
  // offsetWidth (not getBoundingClientRect) — ancestor transforms
  // distort the latter.
  const poolWidths = new Map();
  for (const ch of GLYPHS) {
    probe.textContent = ch;
    poolWidths.set(ch, probe.offsetWidth);
  }

  const spans = [...text].map((ch) => {
    probe.textContent = ch;
    const w = probe.offsetWidth;
    const span = document.createElement('span');
    span.textContent = ch;
    span.dataset.orig = ch;
    span.style.cssText = `display:inline-block;width:${w}px;text-align:center`;
    if (ch.trim()) {
      const pool = [...GLYPHS].filter((g) => poolWidths.get(g) <= w + WIDTH_TOLERANCE);
      /** @type {any} */ (span)._pool = pool.length ? pool : [ch];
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

function scramble(spans) {
  const n = spans.length;
  return new Promise((resolve) => {
    let finished = 0;
    const done = () => { if (++finished === n) resolve(); };

    spans.forEach((span, i) => {
      const orig = span.dataset.orig;
      if (!orig.trim()) { done(); return; }
      const pool = span._pool;

      // Pre-scramble so the very first frame already shows a random
      // glyph; otherwise cells sit on the original char during their
      // wave delay (up to WAVE_MS for the last cell).
      span.textContent = pool[(Math.random() * pool.length) | 0];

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
