// Windowed play mode — the stack runs "as itself" inside its
// cb-window: edit chrome hidden, card sized to its natural pixels,
// buttons fire links, arrow keys + Stop button exit back to authoring.
// Distinct from present.js's fullscreen overlay.
//
// Phase 2: chrome visibility is toggled here imperatively rather than via
// :host(.slide-play-active) rules in a shadow-adopted sheet. The author /
// paint helpers continue to read host.dataset.play to ignore card
// interactions while we're playing.

import { renderCard } from "./render.js";
import { executeLink } from "./link.js";
import { bgForCard } from "./model.js";
import { playTransition } from "./transition.js";
import { runScript } from "./script.js";

export function startPlay(win) {
  const entry = win._instance;
  if (entry.playState) return; // idempotent

  const { stack } = entry;
  // Content root — a ShadowRoot for isolated windows (win.$root). Body
  // queries + the focus check both go through it (document.activeElement
  // reports the shadow host, not the focused node inside).
  const root = entry.root || win.$root;
  // Host (cb-body) — author/paint helpers read data-play here to bail on
  // their own pointer/key handlers while we run.
  const host = /** @type {HTMLElement} */ (root.host || win);
  const cardEl = root.querySelector('[data-slide="card"]');

  // Snapshot current window size so we can restore on stop. Resize
  // the window to wrap the card snugly: card pixels + a small border.
  // The title-bar height comes from cb-window's chrome; we just set
  // the body height to match the card and let the window grow.
  const prevSize = {
    width: win.style.width || win.offsetWidth + "px",
    height: win.style.height || win.offsetHeight + "px",
  };
  const titleBarPx = 28; // cb-window titlebar height; close enough for the resize hint
  const padPx = 8; // breathing room around the card
  win.style.width = stack.width + padPx * 2 + "px";
  win.style.height = stack.height + padPx * 2 + titleBarPx + "px";

  host.dataset.play = "1";
  // Snapshot pre-play chrome state so stop() can restore it byte-for-byte.
  // Each ref slot maps to one element captured by SlideBody.
  const toolbarEl = entry.toolbarEl;
  const paintToolbarEl = entry.paintToolbarEl;
  const statusEl = entry.statusEl;
  const playBarEl = entry.playBarEl;
  const stageEl = entry.stageEl;
  const frameEl = entry.frameEl;
  const prevChrome = {
    toolbar: toolbarEl?.style.display ?? "",
    paintToolbar: paintToolbarEl?.style.display ?? "",
    status: statusEl?.style.display ?? "",
    playBar: playBarEl?.style.display ?? "",
    stagePadding: stageEl?.style.padding ?? "",
    stageBg: stageEl?.style.background ?? "",
    frameBorder: frameEl?.style.border ?? "",
    frameBoxShadow: frameEl?.style.boxShadow ?? "",
  };
  if (toolbarEl) toolbarEl.style.display = "none";
  if (paintToolbarEl) paintToolbarEl.style.display = "none";
  if (statusEl) statusEl.style.display = "none";
  if (playBarEl) playBarEl.style.display = "flex";
  if (stageEl) {
    stageEl.style.padding = "0";
    stageEl.style.background = "#000";
  }
  if (frameEl) {
    frameEl.style.border = "0";
    frameEl.style.boxShadow = "none";
  }

  // Re-render in present mode so resize handles aren't drawn.
  renderCard(cardEl, stack.cards[stack.current], bgForCard(stack, stack.cards[stack.current]), {
    mode: "present",
    width: stack.width,
    height: stack.height,
  });

  // Click: fire button links. Buttons may live on the card layer OR the
  // background layer; look in both. data-layer disambiguates so we don't
  // hit a same-id collision (very unlikely with `obj-` randoms but cheap
  // to be precise).
  const onClick = (/** @type {MouseEvent} */ e) => {
    const target = /** @type {HTMLElement | null} */ (e.target);
    const btnEl = /** @type {HTMLElement | null} */ (target?.closest('[data-kind="button"]'));
    if (!btnEl) return;
    const id = btnEl.dataset.id;
    const layer = btnEl.dataset.layer;
    const card = stack.cards[stack.current];
    const objs = layer === "bg" ? bgForCard(stack, card).objects : card.objects;
    const obj = objs.find((o) => o.id === id);
    if (!obj?.link) return;
    if (obj.link.kind === "rel") {
      const i = stack.current,
        d = obj.link.dir;
      gotoIndex(
        d === "next"
          ? Math.min(i + 1, stack.cards.length - 1)
          : d === "prev"
            ? Math.max(i - 1, 0)
            : d === "first"
              ? 0
              : d === "last"
                ? stack.cards.length - 1
                : i,
      );
    } else if (obj.link.kind === "card") {
      gotoIndex(obj.link.index);
    } else if (obj.link.kind === "script") {
      runScript(obj.link.src, {
        go: gotoIndex,
        count: stack.cards.length,
        current: () => stack.current,
        win,
      });
    } else {
      // url / file — same dispatch as fullscreen present.
      executeLink(win, obj.link);
    }
  };
  cardEl.addEventListener("click", onClick);

  // Keyboard navigation — only when our window is the active doc. Inside
  // an isolated window the focused node lives in the shadow root, so
  // document.activeElement is the host (cb-body); read root.activeElement
  // for the real focus. Proceed when focus is inside this window's content,
  // on the window itself, or on the bare document body (nothing else has
  // grabbed it) — and bail when the user is typing in another control.
  const onKey = (/** @type {KeyboardEvent} */ e) => {
    const inThisWindow =
      root.activeElement != null || // a node inside our shadow has focus
      win.contains(document.activeElement) || // the window host (or light-DOM child) is focused
      document.activeElement === document.body;
    if (!inThisWindow) return;
    if (e.key === "ArrowRight" || e.key === " ") gotoIndex(stack.current + 1);
    else if (e.key === "ArrowLeft") gotoIndex(stack.current - 1);
    else if (e.key === "Home") gotoIndex(0);
    else if (e.key === "End") gotoIndex(stack.cards.length - 1);
    else if (e.key === "Escape") stop();
  };
  window.addEventListener("keydown", onKey);

  // Stop button.
  const stopBtn = root.querySelector('[data-slide="play-stop"]');
  const onStop = () => stop();
  stopBtn?.addEventListener("click", onStop);

  function gotoIndex(i) {
    const prev = stack.current;
    stack.current = Math.max(0, Math.min(i, stack.cards.length - 1));
    const card = stack.cards[stack.current];
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: "present",
      width: stack.width,
      height: stack.height,
    });
    if (stack.current !== prev) playTransition(cardEl, card.transition);
  }

  function stop() {
    if (!entry.playState) return;
    cardEl.removeEventListener("click", onClick);
    window.removeEventListener("keydown", onKey);
    stopBtn?.removeEventListener("click", onStop);
    delete host.dataset.play;
    win.style.width = prevSize.width;
    win.style.height = prevSize.height;
    // Restore the pre-play chrome state.
    if (toolbarEl) toolbarEl.style.display = prevChrome.toolbar;
    if (paintToolbarEl) paintToolbarEl.style.display = prevChrome.paintToolbar;
    if (statusEl) statusEl.style.display = prevChrome.status;
    if (playBarEl) playBarEl.style.display = prevChrome.playBar;
    if (stageEl) {
      stageEl.style.padding = prevChrome.stagePadding;
      stageEl.style.background = prevChrome.stageBg;
    }
    if (frameEl) {
      frameEl.style.border = prevChrome.frameBorder;
      frameEl.style.boxShadow = prevChrome.frameBoxShadow;
    }
    // Re-render back to author mode so handles + edit chrome return.
    const stopCard = stack.cards[stack.current];
    renderCard(cardEl, stopCard, bgForCard(stack, stopCard), {
      mode: "author",
      width: stack.width,
      height: stack.height,
    });
    entry.playState = null;
  }

  entry.playState = { stop };
}

export function stopPlay(win) {
  win._instance?.playState?.stop();
}
