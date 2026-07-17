// Animations driven by Web Animations API so we can await them. All
// helpers respect prefers-reduced-motion: when set, they skip to the end
// state immediately. Durations are short by default; games can override.

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const DEAL_STAGGER_MS = 35;
export const DEAL_DURATION_MS = 250;
export const FLIP_MS = 180;
export const MOVE_MS = 200;

// Run `step(i)` for each i in [0, n), pausing `stagger` ms between steps.
// Returns a cancel fn. Useful for staggered deal animations — each game
// passes a step function that animates the i-th card to its slot.
// Skips the wait entirely under prefers-reduced-motion.
export function staggerSequence(
  n: number,
  step: { (i: number): void; (arg0: number): void },
  stagger = DEAL_STAGGER_MS,
) {
  let canceled = false;
  const reduce = reduceMotion();
  (async () => {
    for (let i = 0; i < n; i++) {
      if (canceled) return;
      step(i);
      if (reduce) continue;
      await new Promise((r) => setTimeout(r, stagger));
    }
  })();
  return () => {
    canceled = true;
  };
}

// Animate `el` from its current screen position to (toX, toY) in its
// parent's coordinate space. We FLIP: read old box, set the new
// left/top, then animate the inverse transform back to zero.
export function moveTo(el: HTMLElement, toX: number, toY: number, ms = MOVE_MS) {
  if (!el) return Promise.resolve();
  const fromX = parseFloat(el.style.left) || 0;
  const fromY = parseFloat(el.style.top) || 0;
  el.style.left = toX + "px";
  el.style.top = toY + "px";
  if (reduceMotion()) return Promise.resolve();
  const dx = fromX - toX;
  const dy = fromY - toY;
  if (dx === 0 && dy === 0) return Promise.resolve();
  const a = el.animate(
    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
    { duration: ms, easing: "cubic-bezier(0.22, 0.61, 0.36, 1)" },
  );
  return a.finished.catch(() => {});
}

// 3D card flip. We swap the card's visible face at the midpoint.
export function flipCard(el: HTMLElement, doSwap: { (): void; (): void }, ms = FLIP_MS) {
  if (!el) return Promise.resolve();
  if (reduceMotion()) {
    doSwap();
    return Promise.resolve();
  }
  const half = ms / 2;
  const a = el.animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(90deg)" }], {
    duration: half,
    easing: "ease-in",
    fill: "forwards",
  });
  return a.finished
    .then(() => {
      doSwap();
      const b = el.animate([{ transform: "rotateY(90deg)" }, { transform: "rotateY(0deg)" }], {
        duration: half,
        easing: "ease-out",
      });
      return b.finished.catch(() => {});
    })
    .catch(() => {
      doSwap();
    });
}

// Shrink + fade and resolve when the animation completes. Caller is
// responsible for removing the element afterwards (we don't because the
// game's logical state often controls DOM lifetime).
export function fadeOut(el: HTMLElement, ms = 220) {
  if (!el) return Promise.resolve();
  if (reduceMotion()) return Promise.resolve();
  const a = el.animate(
    [
      { transform: "scale(1)", opacity: 1 },
      { transform: "scale(0.6)", opacity: 0 },
    ],
    { duration: ms, easing: "cubic-bezier(0.55, 0, 0.65, 1)", fill: "forwards" },
  );
  return a.finished.catch(() => {});
}

// Hint/snap-back when an invalid drop is attempted. The card is already
// at its current spot; we shake it briefly.
export function shake(el: {
  animate: (arg0: { transform: string }[], arg1: { duration: number; easing: string }) => any;
}) {
  if (!el || reduceMotion()) return Promise.resolve();
  const a = el.animate(
    [
      { transform: "translateX(0)" },
      { transform: "translateX(-4px)" },
      { transform: "translateX(4px)" },
      { transform: "translateX(-2px)" },
      { transform: "translateX(0)" },
    ],
    { duration: 180, easing: "ease-out" },
  );
  return a.finished.catch(() => {});
}

// Classic Windows Solitaire winning waterfall. Each card launches off
// the board with a random horizontal velocity, falls under gravity,
// bounces off the bottom edge. We use rAF directly (not WAAPI) because
// the trajectory is computed per-frame.
export function winWaterfall(boardEl: HTMLElement, cardEls: any[], _opts = {}) {
  if (!boardEl || cardEls.length === 0) return Promise.resolve();
  if (reduceMotion()) return Promise.resolve();
  const board = boardEl.getBoundingClientRect();
  const cards = cardEls.map(
    (el: { getBoundingClientRect: () => any; style: { left: string; top: string } }, i: number) => {
      const r = el.getBoundingClientRect();
      return {
        el,
        i,
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        vx: (Math.random() - 0.5) * 8 - (i % 2 ? 4 : -4),
        vy: -Math.random() * 4 - 1,
        w: r.width,
        h: r.height,
        alive: true,
      };
    },
  );
  const gravity = 0.35;
  const restitution = 0.78;
  const bottom = board.height;
  const left = -200;
  const right = board.width + 200;
  let nextIdx = 0;
  let launched = 0;
  const launchEvery = 6; // frames between launches
  let frame = 0;

  return new Promise<void>((resolve) => {
    function tick() {
      frame++;
      if (frame % launchEvery === 0 && nextIdx < cards.length) {
        launched++;
        nextIdx++;
      }
      let anyAlive = false;
      for (let i = 0; i < launched; i++) {
        const c = cards[i];
        if (!c.alive) continue;
        c.vy += gravity;
        c.x += c.vx;
        c.y += c.vy;
        if (c.y + c.h > bottom) {
          c.y = bottom - c.h;
          c.vy = -c.vy * restitution;
          // Friction so it eventually rolls offscreen
          c.vx *= 0.98;
        }
        c.el.style.left = c.x + "px";
        c.el.style.top = c.y + "px";
        if (c.x < left || c.x > right) c.alive = false;
        else anyAlive = true;
      }
      if (anyAlive || nextIdx < cards.length) {
        requestAnimationFrame(tick);
      } else {
        resolve();
      }
    }
    requestAnimationFrame(tick);
  });
}
