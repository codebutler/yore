# Slide Backgrounds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add HyperCard-style shared "backgrounds" to Slide — a shared paint+objects layer that renders behind a card's own paint+objects, so a logo, frame, or navigation button can appear on every card that shares a background.

**Architecture:** Backgrounds become a first-class array on the `stack` (`stack.backgrounds: [{id, paint, objects}]`); each card gains a `bgId` pointing into it. New cards inherit the previous card's `bgId` (adjacency grouping); a new "New Background" toolbar action creates a fresh bg + a fresh card pointing to it. Author mode gets a per-window `editLayer: 'card' | 'bg'` runtime flag, toggled by a new toolbar button — all author + paint mutations route to `currentLayer(entry)` (the card's objects/paint or its bg's), not directly to the card. Render draws bg paint+objects under card paint+objects. Play/present click handlers look up the clicked button in `bg.objects` then `card.objects`. v1 stacks migrate on parse: one empty bg created, all cards assigned to it.

**Tech Stack:** Vanilla ES modules. No test framework — verification is visual via the running browser (Eric usually has dev-server.py running; ask for the port if unsure). Type-check with `bunx tsc -p jsconfig.json`.

---

## File Structure

**Modified:**
- `js/apps/slide/model.js` — backgrounds array, bgId on cards, migration, helpers (`currentBg`, `addBackgroundAfter`, `cleanupOrphanBgs`); `addCardAfter`/`duplicateCard` propagate `bgId`; `deleteCard` cleans up.
- `js/apps/slide/render.js` — `renderCard(target, card, background, opts)` signature change; bg paint canvas + bg objects drawn under card paint + card objects; bg-layer DOM stamped with `data-layer="bg"`.
- `js/apps/slide/author.js` — new `editLayer` state, layer-aware `currentLayer()` helper, layer toggle button wiring, dimming of inactive layer, selection/move/resize/delete operate on active layer.
- `js/apps/slide/paint-tool.js` — `commit()` writes to active layer's `paint` and re-renders both layers; `activate()` binds to the active layer's canvas.
- `js/apps/slide/play.js` — button click lookup walks bg first then card; arrow-key nav re-renders both layers.
- `js/apps/slide/present.js` — same button lookup change; render call passes background.
- `js/apps/slide/index.js` — pass `bg` into renderCard calls (init + gotoCard); wire new "New Background" button; statusbar label includes layer chip; init `entry.editLayer = 'card'`.
- `js/apps/slide/template.html` — add `<button class="slide-bg-toggle">` and `<button class="slide-newbg">` to toolbar; add `<span class="slide-layer-chip">` to statusbar.
- `js/apps/slide/style.css` — `.slide-edit-bg` mode rules (dim card layer; bg layer crisp) and vice versa; toggle/newbg button active states; layer chip styling.
- `docs/superpowers/plans/2026-05-24-slide-app.md` — remove "Backgrounds" from the Out-of-Scope list since this plan implements it.

**No new files.** Each existing module has one responsibility and the changes fit; no decomposition needed.

---

## Task 1: Model — backgrounds array, bgId, migration, helpers

**Files:**
- Modify: `js/apps/slide/model.js`

- [ ] **Step 1: Rewrite `js/apps/slide/model.js` to v2 schema with backgrounds**

Replace the entire file contents:

```javascript
// Pure data helpers for a Slide stack. No DOM, no async, no VFS.
//
// v2 schema: stacks have a `backgrounds` array; each card has a `bgId`
// pointing into it. v1 stacks (no `backgrounds`) migrate on parse by
// creating one empty background and assigning every card to it.

const DEFAULT_W = 640;
const DEFAULT_H = 400;
const rand = () => Math.random().toString(36).slice(2, 10);

export function newBackground() {
  return { id: 'bg-' + rand(), paint: '', objects: [] };
}

export function newCard(bgId) {
  return { id: 'card-' + rand(), bgId, paint: '', objects: [] };
}

export function newStack() {
  const bg = newBackground();
  return {
    version: 2,
    width: DEFAULT_W,
    height: DEFAULT_H,
    current: 0,
    backgrounds: [bg],
    cards: [newCard(bg.id)],
  };
}

export function parseStack(body) {
  let raw;
  try { raw = typeof body === 'string' ? JSON.parse(body) : body; }
  catch { raw = null; }
  if (!raw || typeof raw !== 'object') return newStack();

  // Backgrounds: migrate v1 (no `backgrounds`) by creating one empty bg.
  let backgrounds = Array.isArray(raw.backgrounds) && raw.backgrounds.length
    ? raw.backgrounds.map(normalizeBackground)
    : [newBackground()];

  // Cards: every card needs a valid bgId pointing into backgrounds.
  // If missing or stale, fall back to the first bg.
  const validBgIds = new Set(backgrounds.map(b => b.id));
  const fallbackBgId = backgrounds[0].id;
  const cards = Array.isArray(raw.cards) && raw.cards.length
    ? raw.cards.map(c => normalizeCard(c, validBgIds, fallbackBgId))
    : [newCard(fallbackBgId)];

  return {
    version: 2,
    width:   Number.isFinite(raw.width)  ? raw.width  : DEFAULT_W,
    height:  Number.isFinite(raw.height) ? raw.height : DEFAULT_H,
    current: clamp(raw.current ?? 0, 0, cards.length - 1),
    backgrounds,
    cards,
  };
}

function normalizeBackground(b) {
  return {
    id:    typeof b?.id === 'string'    ? b.id    : 'bg-' + rand(),
    paint: typeof b?.paint === 'string' ? b.paint : '',
    objects: Array.isArray(b?.objects) ? b.objects.filter(isValidObject) : [],
  };
}

function normalizeCard(c, validBgIds, fallbackBgId) {
  const bgId = typeof c?.bgId === 'string' && validBgIds.has(c.bgId) ? c.bgId : fallbackBgId;
  return {
    id:    typeof c?.id === 'string'    ? c.id    : 'card-' + rand(),
    bgId,
    paint: typeof c?.paint === 'string' ? c.paint : '',
    objects: Array.isArray(c?.objects) ? c.objects.filter(isValidObject) : [],
  };
}

function isValidObject(o) {
  return o && typeof o === 'object'
    && (o.kind === 'text' || o.kind === 'button' || o.kind === 'image')
    && Number.isFinite(o.x) && Number.isFinite(o.y)
    && Number.isFinite(o.w) && Number.isFinite(o.h);
}

export function serializeStack(stack) { return JSON.stringify(stack); }

export function newObject(kind, props = {}) {
  const base = { id: 'obj-' + rand(), kind, x: 0, y: 0, w: 100, h: 30 };
  if (kind === 'text')   return { ...base, content: '', ...props };
  if (kind === 'button') return { ...base, label: 'Button', link: { kind: 'rel', dir: 'next' }, ...props };
  if (kind === 'image')  return { ...base, src: '', ...props };
  throw new Error('unknown object kind: ' + kind);
}

// Background of the currently-visible card. Always returns a bg
// (parseStack guarantees at least one bg + every card has a valid bgId).
export function currentBg(stack) {
  const card = stack.cards[stack.current];
  return stack.backgrounds.find(b => b.id === card.bgId) ?? stack.backgrounds[0];
}

export function bgForCard(stack, card) {
  return stack.backgrounds.find(b => b.id === card.bgId) ?? stack.backgrounds[0];
}

export function addCardAfter(stack, index) {
  // Adjacency rule: new card inherits the current card's bgId.
  const card = newCard(stack.cards[index].bgId);
  stack.cards.splice(index + 1, 0, card);
  stack.current = index + 1;
  return card;
}

// Create a new background AND a new card pointing to it, inserted
// after `index`. This is the user-visible "New Background" action.
export function addBackgroundAfter(stack, index) {
  const bg = newBackground();
  stack.backgrounds.push(bg);
  const card = newCard(bg.id);
  stack.cards.splice(index + 1, 0, card);
  stack.current = index + 1;
  return { bg, card };
}

export function deleteCard(stack, index) {
  if (stack.cards.length <= 1) return false;
  stack.cards.splice(index, 1);
  stack.current = Math.min(stack.current, stack.cards.length - 1);
  cleanupOrphanBgs(stack);
  return true;
}

// Drop any background no card points to. Always preserves at least one
// background (we still need a target for the surviving card[s]).
export function cleanupOrphanBgs(stack) {
  if (stack.backgrounds.length <= 1) return;
  const used = new Set(stack.cards.map(c => c.bgId));
  stack.backgrounds = stack.backgrounds.filter(b => used.has(b.id));
  if (stack.backgrounds.length === 0) {
    // Defensive: should never happen given the early-return above plus
    // the card-list-not-empty invariant, but if it does, recreate one
    // empty bg and reassign every card to it.
    const bg = newBackground();
    stack.backgrounds = [bg];
    for (const c of stack.cards) c.bgId = bg.id;
  }
}

export function duplicateCard(stack, index) {
  const src = stack.cards[index];
  const clone = {
    id: 'card-' + rand(),
    bgId: src.bgId,
    paint: src.paint,
    objects: src.objects.map(o => ({ ...o, id: 'obj-' + rand() })),
  };
  stack.cards.splice(index + 1, 0, clone);
  stack.current = index + 1;
  return clone;
}

function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}
```

- [ ] **Step 2: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS (no new errors in `js/apps/slide/model.js`).

- [ ] **Step 3: Visual smoke-test (existing stack still opens)**

Reload the running browser. Open the Slide app. The previously-saved stack should still open and render — migration runs silently. Add a card, delete a card, duplicate a card — all still work. (No background UI yet; we're only verifying the migration doesn't break the existing app.)

- [ ] **Step 4: Commit**

```bash
git add js/apps/slide/model.js
git commit -m "feat(slide): add backgrounds to stack model with v1 migration"
```

---

## Task 2: Render — draw background layer behind card layer

**Files:**
- Modify: `js/apps/slide/render.js`

- [ ] **Step 1: Rewrite `js/apps/slide/render.js` to render bg+card layers**

Replace the entire file contents:

```javascript
// Render a card into a target div. Used by author + present modes.
//
// Layers (bottom-to-top): bg paint, bg objects, card paint, card objects.
// Bg-layer DOM is stamped with data-layer="bg"; card-layer with
// data-layer="card". Click handlers and the author's selection logic
// use that attribute to resolve the right objects array.

export function renderCard(targetEl, card, background, opts = {}) {
  const mode  = opts.mode  || 'author';
  const width = opts.width  || 640;
  const height = opts.height || 400;

  targetEl.replaceChildren();
  targetEl.style.width  = width  + 'px';
  targetEl.style.height = height + 'px';

  appendPaintCanvas(targetEl, background?.paint || '', width, height, 'bg');
  if (background) {
    for (const obj of background.objects) {
      targetEl.appendChild(buildObjectEl(obj, mode, 'bg'));
    }
  }

  appendPaintCanvas(targetEl, card.paint || '', width, height, 'card');
  for (const obj of card.objects) {
    targetEl.appendChild(buildObjectEl(obj, mode, 'card'));
  }
}

function appendPaintCanvas(targetEl, dataURL, width, height, layer) {
  const canvas = document.createElement('canvas');
  canvas.className = 'slide-paint';
  canvas.dataset.layer = layer;
  canvas.width  = width;
  canvas.height = height;
  if (dataURL) {
    const img = new Image();
    img.onload = () => canvas.getContext('2d').drawImage(img, 0, 0);
    img.src = dataURL;
  }
  targetEl.appendChild(canvas);
}

function buildObjectEl(obj, mode, layer) {
  const el = document.createElement('div');
  el.className = 'slide-obj slide-obj-' + obj.kind;
  el.dataset.id = obj.id;
  el.dataset.layer = layer;
  el.style.left = obj.x + 'px';
  el.style.top  = obj.y + 'px';
  el.style.width  = obj.w + 'px';
  el.style.height = obj.h + 'px';

  if (obj.kind === 'text') {
    el.textContent = obj.content || '';
  } else if (obj.kind === 'button') {
    el.textContent = obj.label || 'Button';
  } else if (obj.kind === 'image' && obj.src) {
    const img = document.createElement('img');
    img.src = obj.src;
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = 'fill';
    img.draggable = false;
    el.appendChild(img);
  }

  if (mode === 'author') {
    const handle = document.createElement('div');
    handle.className = 'slide-resize';
    el.appendChild(handle);
  }
  return el;
}
```

- [ ] **Step 2: Update every `renderCard(...)` call site to pass the background**

The signature changed from `renderCard(el, card, opts)` to `renderCard(el, card, background, opts)`. Six call sites:

In `js/apps/slide/index.js`, replace the two existing `renderCard(cardEl, ...)` calls.

Find this block (inside `wireSlideWindow`):

```javascript
    const cardEl = entry.win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    renderCard(cardEl, entry.stack.cards[entry.stack.current], {
      mode: 'author', width: entry.stack.width, height: entry.stack.height,
    });
```

Replace with:

```javascript
    const cardEl = entry.win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    const { bgForCard } = await import('./model.js');
    const card0 = entry.stack.cards[entry.stack.current];
    renderCard(cardEl, card0, bgForCard(entry.stack, card0), {
      mode: 'author', width: entry.stack.width, height: entry.stack.height,
    });
```

Find this block (inside `gotoCard`):

```javascript
  async function gotoCard(win, index) {
    const { stack } = win._instance;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    const cardEl = win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    renderCard(cardEl, stack.cards[stack.current], {
      mode: 'author', width: stack.width, height: stack.height,
    });
    win._instance.author?.onCardChange?.();
    updateStatusLabel(win);
    scheduleSave(win);
  }
```

Replace with:

```javascript
  async function gotoCard(win, index) {
    const { stack } = win._instance;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    const cardEl = win.querySelector('.slide-card');
    const { renderCard } = await import('./render.js');
    const { bgForCard } = await import('./model.js');
    const card = stack.cards[stack.current];
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: 'author', width: stack.width, height: stack.height,
    });
    win._instance.author?.onCardChange?.();
    updateStatusLabel(win);
    scheduleSave(win);
  }
```

In `js/apps/slide/author.js`, find the `rerender` helper:

```javascript
  function rerender() {
    const { stack } = win._instance;
    renderCard(cardEl, currentCard(), { mode: 'author', width: stack.width, height: stack.height });
    if (selectedId) select(selectedId);
  }
```

Replace with:

```javascript
  function rerender() {
    const { stack } = win._instance;
    const card = currentCard();
    renderCard(cardEl, card, bgForCard(stack, card), { mode: 'author', width: stack.width, height: stack.height });
    if (selectedId) select(selectedId);
  }
```

At the top of `author.js`, update the import:

```javascript
import { newObject } from './model.js';
```

Replace with:

```javascript
import { newObject, bgForCard } from './model.js';
```

In `js/apps/slide/play.js`, find the initial `renderCard(...)` in `startPlay`:

```javascript
  renderCard(cardEl, stack.cards[stack.current], {
    mode: 'present', width: stack.width, height: stack.height,
  });
```

Replace with:

```javascript
  renderCard(cardEl, stack.cards[stack.current], bgForCard(stack, stack.cards[stack.current]), {
    mode: 'present', width: stack.width, height: stack.height,
  });
```

Find the `gotoIndex` re-render in the same file:

```javascript
  function gotoIndex(i) {
    stack.current = Math.max(0, Math.min(i, stack.cards.length - 1));
    renderCard(cardEl, stack.cards[stack.current], {
      mode: 'present', width: stack.width, height: stack.height,
    });
  }
```

Replace with:

```javascript
  function gotoIndex(i) {
    stack.current = Math.max(0, Math.min(i, stack.cards.length - 1));
    const card = stack.cards[stack.current];
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: 'present', width: stack.width, height: stack.height,
    });
  }
```

And the re-render to author mode in `stop()`:

```javascript
    renderCard(cardEl, stack.cards[stack.current], {
      mode: 'author', width: stack.width, height: stack.height,
    });
```

Replace with:

```javascript
    const stopCard = stack.cards[stack.current];
    renderCard(cardEl, stopCard, bgForCard(stack, stopCard), {
      mode: 'author', width: stack.width, height: stack.height,
    });
```

At the top of `play.js`, update the imports — add `bgForCard`:

```javascript
import { renderCard } from './render.js';
import { executeLink } from './link.js';
```

Replace with:

```javascript
import { renderCard } from './render.js';
import { executeLink } from './link.js';
import { bgForCard } from './model.js';
```

In `js/apps/slide/present.js`, find `paintCurrent`:

```javascript
  function paintCurrent() {
    renderCard(card, stack.cards[idx], { mode: 'present', width: stack.width, height: stack.height });
  }
```

Replace with:

```javascript
  function paintCurrent() {
    const c = stack.cards[idx];
    renderCard(card, c, bgForCard(stack, c), { mode: 'present', width: stack.width, height: stack.height });
  }
```

At the top of `present.js`, update imports:

```javascript
import { renderCard } from './render.js';
import { executeLink } from './link.js';
```

Replace with:

```javascript
import { renderCard } from './render.js';
import { executeLink } from './link.js';
import { bgForCard } from './model.js';
```

- [ ] **Step 3: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS.

- [ ] **Step 4: Visual smoke-test (existing stack still renders)**

Reload the browser. Open the Slide app. The existing stack should still render exactly as before (the migrated empty bg adds no visible pixels). Navigate cards (prev/next) — still works. Inspect a `.slide-card`'s children: there should now be two `<canvas class="slide-paint">` elements (one `data-layer="bg"` and one `data-layer="card"`) and objects with `data-layer="card"`.

- [ ] **Step 5: Commit**

```bash
git add js/apps/slide/render.js js/apps/slide/index.js js/apps/slide/author.js js/apps/slide/play.js js/apps/slide/present.js
git commit -m "feat(slide): render bg paint+objects beneath card layer"
```

---

## Task 3: Author — layer toggle button, route edits to active layer

**Files:**
- Modify: `js/apps/slide/template.html`
- Modify: `js/apps/slide/author.js`
- Modify: `js/apps/slide/index.js`
- Modify: `js/apps/slide/style.css`

- [ ] **Step 1: Add the layer-toggle button to the toolbar**

In `js/apps/slide/template.html`, find:

```html
      <button class="slide-tool" data-tool="paint"   data-tooltip="Paint"><span class="px-icon px-edit"></span></button>
      <span class="slide-sep"></span>
      <button class="slide-newcard"    data-tooltip="New Card"><span class="px-icon px-plus"></span></button>
```

Replace with:

```html
      <button class="slide-tool" data-tool="paint"   data-tooltip="Paint"><span class="px-icon px-edit"></span></button>
      <span class="slide-sep"></span>
      <button class="slide-bg-toggle"  data-tooltip="Edit Background"><span class="px-icon px-layers"></span></button>
      <span class="slide-sep"></span>
      <button class="slide-newcard"    data-tooltip="New Card"><span class="px-icon px-plus"></span></button>
```

(`px-layers` is shipped in pixelarticons v2.1.1 — no icon work needed. If a future build drops it, swap to any layered-style glyph already present.)

- [ ] **Step 2: Init `editLayer` on the window instance**

In `js/apps/slide/index.js`, find the `setup` callback inside `mountWindow`:

```javascript
      setup: (mountedWin) => {
        const entry = { win: mountedWin, id, path: entryStat.path, stack: null, saveTimer: null };
        mountedWin._instance = entry;
        entry.ready = wireSlideWindow(entry);
      },
```

Replace with:

```javascript
      setup: (mountedWin) => {
        const entry = { win: mountedWin, id, path: entryStat.path, stack: null, saveTimer: null, editLayer: 'card' };
        mountedWin._instance = entry;
        entry.ready = wireSlideWindow(entry);
      },
```

- [ ] **Step 3: Add layer-aware helpers + toggle wiring to `author.js`**

In `js/apps/slide/author.js`, find:

```javascript
  function currentCard() {
    const { stack } = win._instance;
    return stack.cards[stack.current];
  }
  function findObj(id) {
    return currentCard().objects.find(o => o.id === id);
  }
```

Replace with:

```javascript
  function currentCard() {
    const { stack } = win._instance;
    return stack.cards[stack.current];
  }
  // The container whose `.objects` array gets mutated by drag-to-place,
  // move, resize, delete. Driven by editLayer on the window instance.
  function currentLayer() {
    const { stack, editLayer } = win._instance;
    if (editLayer === 'bg') return bgForCard(stack, currentCard());
    return currentCard();
  }
  function findObj(id) {
    return currentLayer().objects.find(o => o.id === id);
  }
```

Then in the same file, find every `currentCard().objects.push(obj)` — there are three such pushes (text/button/image drag-place; clipart; file-pick image-place). Replace each `currentCard().objects.push(obj)` with `currentLayer().objects.push(obj)`. Three sites:

Site 1 (clipart click handler):
```javascript
    const obj = newObject('image', { x, y, w, h, src: result.dataUrl });
    currentCard().objects.push(obj);
    rerender();
```
becomes:
```javascript
    const obj = newObject('image', { x, y, w, h, src: result.dataUrl });
    currentLayer().objects.push(obj);
    rerender();
```

Site 2 (image-tool file-pick):
```javascript
        const obj = newObject('image', { x, y, w, h, src });
        currentCard().objects.push(obj);
        rerender();
```
becomes:
```javascript
        const obj = newObject('image', { x, y, w, h, src });
        currentLayer().objects.push(obj);
        rerender();
```

Site 3 (text/button drag-to-place):
```javascript
    const obj = newObject(tool, { x, y, w: 1, h: 1 });
    currentCard().objects.push(obj);
    rerender();
```
becomes:
```javascript
    const obj = newObject(tool, { x, y, w: 1, h: 1 });
    currentLayer().objects.push(obj);
    rerender();
```

Find the Delete/Backspace handler:

```javascript
  win.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (!selectedId) return;
    if (win.classList.contains('slide-play-active')) return;
    if (e.target.closest('[contenteditable="true"]')) return;
    const card = currentCard();
    card.objects = card.objects.filter(o => o.id !== selectedId);
    select(null);
    rerender();
    scheduleSave(win);
  });
```

Replace with:

```javascript
  win.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (!selectedId) return;
    if (win.classList.contains('slide-play-active')) return;
    if (e.target.closest('[contenteditable="true"]')) return;
    const layer = currentLayer();
    layer.objects = layer.objects.filter(o => o.id !== selectedId);
    select(null);
    rerender();
    scheduleSave(win);
  });
```

Now add the layer toggle wiring. Find the end of the function body (just before `function clamp(...) {` outside `attachAuthor`). Inside `attachAuthor`, after the existing `setTool('pointer');` and before the `cardEl.addEventListener('pointerdown', ...)` block, add:

```javascript
  // Layer toggle ("Edit Background" button). Flips win._instance.editLayer
  // between 'card' and 'bg'. Clears selection on flip — selection IDs are
  // not unique across layers, so the previous selectedId may belong to
  // the now-hidden-from-editing layer.
  const bgToggleBtn = win.querySelector('.slide-bg-toggle');
  bgToggleBtn?.addEventListener('click', () => {
    if (win.classList.contains('slide-play-active')) return;
    const entry = win._instance;
    entry.editLayer = entry.editLayer === 'bg' ? 'card' : 'bg';
    syncLayerUI();
    select(null);
    if (tool === 'paint') {
      // Paint is bound to a specific canvas; rebind to the new layer.
      win._instance.paintTool?.deactivate();
      win._instance.paintTool?.activate();
    }
    win._instance.updateStatusLabel?.(win);
  });

  function syncLayerUI() {
    const { editLayer } = win._instance;
    if (editLayer === 'bg') {
      win.classList.add('slide-edit-bg');
      bgToggleBtn?.setAttribute('data-active', '');
    } else {
      win.classList.remove('slide-edit-bg');
      bgToggleBtn?.removeAttribute('data-active');
    }
  }
  // Default state.
  syncLayerUI();
```

In the return statement at the bottom of `attachAuthor`, expose `syncLayerUI` so `gotoCard` can re-call it after re-render (in case the bg changes between cards):

```javascript
  return { setTool, rerender, select, onCardChange };
```

becomes:

```javascript
  return { setTool, rerender, select, onCardChange, syncLayerUI };
```

Also, in `onCardChange`, clear selection because a different card might be on a different bg (and the selected obj id may not exist in the new layer):

Existing:

```javascript
  function onCardChange() { select(null); }
```

That's already correct — keep it.

- [ ] **Step 4: Make selection only target objects on the active layer**

In `js/apps/slide/author.js`, find the `pointerdown` handler:

```javascript
  cardEl.addEventListener('pointerdown', (e) => {
    // Play mode owns clicks while active — bail.
    if (win.classList.contains('slide-play-active')) return;
    // Paint mode owns its own pointerdown — bail.
    if (tool === 'paint') return;
    const objEl  = e.target.closest('.slide-obj');
    const handle = e.target.closest('.slide-resize');
```

Replace with (we'll filter clicks to only the active layer's objects):

```javascript
  cardEl.addEventListener('pointerdown', (e) => {
    // Play mode owns clicks while active — bail.
    if (win.classList.contains('slide-play-active')) return;
    // Paint mode owns its own pointerdown — bail.
    if (tool === 'paint') return;
    const activeLayer = win._instance.editLayer; // 'card' | 'bg'
    const objEl  = /** @type {HTMLElement | null} */ (e.target.closest('.slide-obj'));
    const handle = e.target.closest('.slide-resize');
    // Ignore clicks on objects that belong to the inactive layer (they
    // still receive pointer-events for the layer-flip UX to feel right
    // — you can click their location, but the click hits empty space
    // from the editor's POV).
    if (objEl && objEl.dataset.layer !== activeLayer) {
      select(null);
      return;
    }
```

The rest of the handler stays the same.

- [ ] **Step 5: Update the `select` helper to scope by layer**

Find:

```javascript
  function select(id) {
    selectedId = id;
    cardEl.querySelectorAll('.slide-obj').forEach(el => {
      el.classList.toggle('is-selected', el.dataset.id === id);
    });
  }
```

Replace with:

```javascript
  function select(id) {
    selectedId = id;
    const activeLayer = win._instance.editLayer;
    cardEl.querySelectorAll('.slide-obj').forEach(el => {
      const hit = el.dataset.id === id && el.dataset.layer === activeLayer;
      el.classList.toggle('is-selected', hit);
    });
  }
```

- [ ] **Step 6: Add CSS for layer-mode visual dimming + toggle active state**

In `js/apps/slide/style.css`, inside the `@scope (cb-window[app="slide"])` block, add (after the `.slide-tool[data-active]` rule):

```css
  /* Layer-toggle active state — same chip as the regular tool buttons. */
  .slide-bg-toggle[data-active] {
    background: rgb(var(--c-accent) / 0.25);
  }

  /* Dim the inactive layer so the user sees clearly which layer is being
     edited. Card objects sit on top of bg objects in the DOM, so we just
     toggle opacity on the two `.slide-obj[data-layer="..."]` groups and
     the matching paint canvases. */
  .slide-edit-bg .slide-card .slide-obj[data-layer="card"],
  .slide-edit-bg .slide-card canvas.slide-paint[data-layer="card"] {
    opacity: 0.35;
  }
  .slide-card .slide-obj[data-layer="card"],
  .slide-card canvas.slide-paint[data-layer="card"] { opacity: 1; }

  /* And when editing the card layer (default), dim the bg layer so the
     user remembers the bg is shared. */
  .slide-card .slide-obj[data-layer="bg"],
  .slide-card canvas.slide-paint[data-layer="bg"] {
    opacity: 0.55;
  }
  .slide-edit-bg .slide-card .slide-obj[data-layer="bg"],
  .slide-edit-bg .slide-card canvas.slide-paint[data-layer="bg"] {
    opacity: 1;
  }
```

(Two of these selectors live INSIDE the `@scope` block, so `.slide-edit-bg` resolves on `cb-window[app="slide"]` — the class we add in `syncLayerUI`. The class is on the cb-window root, but `@scope` makes the scope-root the implicit start of the selector, so `.slide-edit-bg .slide-card ...` reads as "when the scope-root has `.slide-edit-bg`, dim the matching descendants" — exactly what we want.)

- [ ] **Step 7: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS.

- [ ] **Step 8: Visual verification**

Reload the browser. Open Slide.

1. Toolbar shows the new "Edit Background" button (layered glyph) between Paint and New Card.
2. Click it → button gets the accent-tinted active state; the card layer dims (~35% opacity); the bg layer (currently empty) snaps to full opacity.
3. With the bg toggle ON, pick the Text tool, drag a text box across the card. Type something. → The text gets stamped on the BG layer (it appears with `data-layer="bg"` in DevTools).
4. Click the bg toggle again → bg-mode off. The text you just typed dims (it's on the bg layer, which is now inactive). Existing card objects (if any) are crisp.
5. Navigate next/prev — the bg-layer text persists across cards (they all share the migrated bg).
6. Save (reload) → bg text survives.

- [ ] **Step 9: Commit**

```bash
git add js/apps/slide/template.html js/apps/slide/author.js js/apps/slide/index.js js/apps/slide/style.css
git commit -m "feat(slide): layer toggle routes edits to bg or card layer"
```

---

## Task 4: Paint tool — commit + activate against active layer

**Files:**
- Modify: `js/apps/slide/paint-tool.js`

- [ ] **Step 1: Route paint canvas + commit to the active layer**

In `js/apps/slide/paint-tool.js`, find `activate`:

```javascript
  function activate() {
    if (active) return;
    active = true;
    win.classList.add('slide-paint-active');
    const canvas = cardEl.querySelector('canvas.slide-paint');
    ctx = canvas.getContext('2d');
    // Set pencil as default active paint tool.
    subbar.querySelectorAll('button').forEach(x => {
      if (x.dataset.ptool === ptool) x.setAttribute('data-active', '');
      else x.removeAttribute('data-active');
    });
  }
```

Replace with:

```javascript
  function activate() {
    if (active) return;
    active = true;
    win.classList.add('slide-paint-active');
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas.slide-paint[data-layer="${layer}"]`)
    );
    if (!canvas) { active = false; win.classList.remove('slide-paint-active'); return; }
    ctx = canvas.getContext('2d');
    // Set pencil as default active paint tool.
    subbar.querySelectorAll('button').forEach(x => {
      if (x.dataset.ptool === ptool) x.setAttribute('data-active', '');
      else x.removeAttribute('data-active');
    });
  }
```

Find `commit`:

```javascript
  function commit() {
    const canvas = cardEl.querySelector('canvas.slide-paint');
    if (!canvas) return;
    const card = win._instance.stack.cards[win._instance.stack.current];
    card.paint = canvas.toDataURL('image/png');
    scheduleSave(win);
  }
```

Replace with:

```javascript
  async function commit() {
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas.slide-paint[data-layer="${layer}"]`)
    );
    if (!canvas) return;
    const { stack } = win._instance;
    const dataURL = canvas.toDataURL('image/png');
    if (layer === 'bg') {
      const { bgForCard } = await import('./model.js');
      bgForCard(stack, stack.cards[stack.current]).paint = dataURL;
    } else {
      stack.cards[stack.current].paint = dataURL;
    }
    scheduleSave(win);
  }
```

(The dynamic import is per-existing-style — `bgForCard` is pure, async import just keeps the model.js dependency at the call site without re-importing it twice in this file.)

- [ ] **Step 2: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS.

- [ ] **Step 3: Visual verification**

Reload.

1. With layer toggle OFF (card layer), pick Paint, scribble — the scribble goes to the card layer (visible only on this card).
2. Next card → scribble does NOT appear on the next card. ✓ (card paint is per-card).
3. Flip layer toggle ON (bg). Pick Paint, scribble a different color/pattern.
4. Next card → bg scribble PERSISTS across every card sharing this bg.
5. Reload → both card scribble + bg scribble persist.

- [ ] **Step 4: Commit**

```bash
git add js/apps/slide/paint-tool.js
git commit -m "feat(slide): paint tool draws on active layer (card or bg)"
```

---

## Task 5: New Background button (and Bg-aware navigation)

**Files:**
- Modify: `js/apps/slide/template.html`
- Modify: `js/apps/slide/index.js`

- [ ] **Step 1: Add the "New Background" button**

In `js/apps/slide/template.html`, find the New Card / Duplicate Card / Delete Card cluster:

```html
      <button class="slide-newcard"    data-tooltip="New Card"><span class="px-icon px-plus"></span></button>
      <button class="slide-dupcard"    data-tooltip="Duplicate Card"><span class="px-icon px-copy"></span></button>
      <button class="slide-deletecard" data-tooltip="Delete Card"><span class="px-icon px-trash"></span></button>
```

Replace with:

```html
      <button class="slide-newcard"    data-tooltip="New Card"><span class="px-icon px-plus"></span></button>
      <button class="slide-newbg"      data-tooltip="New Background"><span class="px-icon px-layers-plus"></span></button>
      <button class="slide-dupcard"    data-tooltip="Duplicate Card"><span class="px-icon px-copy"></span></button>
      <button class="slide-deletecard" data-tooltip="Delete Card"><span class="px-icon px-trash"></span></button>
```

If `px-layers-plus` is not present in the current pixelarticons drop (it's not in v1.x; v2.1.1 ships it), fall back to `px-plus` and accept that the icon is ambiguous against New Card — Eric can swap glyphs later. Run `ls img/icons/pixelarticons/svg/ | grep -E '^layers'` to check first; if no `layers-plus.svg`, use `px-layers` with no fallback ambiguity since the bg-toggle icon should already be visually distinct from New Card's plain plus.

Actually, simpler: check the manifest in code:

```bash
grep '"layers' img/icons/manifest.json | head
```

If `layers-plus.svg` is missing, edit the template to:

```html
      <button class="slide-newbg"      data-tooltip="New Background"><span class="px-icon px-layers"></span></button>
```

(Same glyph as bg-toggle is acceptable when paired with the distinct `New Background` tooltip — the toggle has the accent active state, the "+" button doesn't.)

Per the CLAUDE.md "One icon, one meaning per toolbar" rule, prefer `px-layers-plus` if it exists. If not, draw a tiny `pc/layers-plus.svg` (CLAUDE.md "## Icons" section explains the build step) before merging.

- [ ] **Step 2: Wire the New Background button**

In `js/apps/slide/index.js`, find this block inside `wireSlideWindow`:

```javascript
    entry.win.querySelector('.slide-newcard')?.addEventListener('click', () => {
      addCardAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });
```

Add after it (still inside `wireSlideWindow`):

```javascript
    entry.win.querySelector('.slide-newbg')?.addEventListener('click', async () => {
      const { addBackgroundAfter } = await import('./model.js');
      addBackgroundAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });
```

Update the top-of-file import:

```javascript
import { parseStack, serializeStack, addCardAfter, deleteCard, duplicateCard } from './model.js';
```

becomes:

```javascript
import { parseStack, serializeStack, addCardAfter, deleteCard, duplicateCard } from './model.js';
// addBackgroundAfter and bgForCard are imported dynamically at their call sites.
```

(No change needed — leave the static import as-is; dynamic import inside the handler keeps the change small.)

- [ ] **Step 3: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS.

- [ ] **Step 4: Visual verification**

Reload.

1. Toolbar shows "New Background" between "New Card" and "Duplicate Card".
2. Open a stack with 3 cards (Card 1, 2, 3) all on the same bg (the migrated one). Scribble on the bg layer — visible on all 3.
3. Click into Card 2 (statusbar Card 2 of 3). Click "New Background" → a new card "Card 3 of 4" appears, and the bg scribble is GONE on this new card (it has its own fresh bg).
4. Navigate prev → Card 2 still has the original scribble.
5. Click New Card → another card appears AFTER the new-bg card, and it inherits the new-bg (adjacency rule). Still no scribble.
6. Navigate to Card 1 → original scribble.
7. Delete the new-bg card → bg auto-cleans up (Card 4 of 4 disappears; we're back to a 4-card stack on the original bg).
8. Reload → all of the above survives serialization.

- [ ] **Step 5: Commit**

```bash
git add js/apps/slide/template.html js/apps/slide/index.js
git commit -m "feat(slide): add New Background toolbar action"
```

---

## Task 6: Statusbar layer chip

**Files:**
- Modify: `js/apps/slide/template.html`
- Modify: `js/apps/slide/index.js`
- Modify: `js/apps/slide/style.css`

- [ ] **Step 1: Add the layer chip to the statusbar**

In `js/apps/slide/template.html`, find:

```html
    <cb-statusbar class="slide-status">
      <button class="slide-prev" data-tooltip="Previous Card"><span class="px-icon px-chevron-left"></span></button>
      <span class="slide-card-label cb-selectable">Card 1 of 1</span>
      <button class="slide-next" data-tooltip="Next Card"><span class="px-icon px-chevron-right"></span></button>
    </cb-statusbar>
```

Replace with:

```html
    <cb-statusbar class="slide-status">
      <button class="slide-prev" data-tooltip="Previous Card"><span class="px-icon px-chevron-left"></span></button>
      <span class="slide-card-label cb-selectable">Card 1 of 1</span>
      <span class="slide-layer-chip"></span>
      <button class="slide-next" data-tooltip="Next Card"><span class="px-icon px-chevron-right"></span></button>
    </cb-statusbar>
```

- [ ] **Step 2: Update `updateStatusLabel` to also paint the layer chip**

In `js/apps/slide/index.js`, find:

```javascript
  function updateStatusLabel(win) {
    const { stack } = win._instance;
    const label = win.querySelector('.slide-card-label');
    if (label) label.textContent = `Card ${stack.current + 1} of ${stack.cards.length}`;
  }
```

Replace with:

```javascript
  function updateStatusLabel(win) {
    const { stack, editLayer } = win._instance;
    const label = win.querySelector('.slide-card-label');
    if (label) label.textContent = `Card ${stack.current + 1} of ${stack.cards.length}`;
    const chip = win.querySelector('.slide-layer-chip');
    if (chip) {
      chip.textContent = editLayer === 'bg' ? 'Background' : '';
    }
  }
```

Then make the chip update on layer toggle. In `js/apps/slide/author.js`, find the toggle handler (added in Task 3):

```javascript
    win._instance.updateStatusLabel?.(win);
```

That line already calls it — but we need to expose `updateStatusLabel` on `_instance`. In `js/apps/slide/index.js`, find `wireSlideWindow`'s tail and add (right before the closing brace of `wireSlideWindow`):

```javascript
    entry.updateStatusLabel = () => updateStatusLabel(entry.win);
```

(Place this immediately after the existing `entry.goto = (i) => gotoCard(entry.win, i);` line, since both are exposed instance shortcuts.)

In `author.js`, swap:

```javascript
    win._instance.updateStatusLabel?.(win);
```

to:

```javascript
    win._instance.updateStatusLabel?.();
```

(Argument-less, since the closure already binds to entry.win.)

- [ ] **Step 3: Style the chip**

In `js/apps/slide/style.css`, inside the `@scope` block, add (after `.slide-status .slide-card-label`):

```css
  .slide-status .slide-layer-chip {
    font: 12px/1 'VT323', monospace;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgb(var(--c-accent));
    padding: 2px 6px;
    border: 1px solid rgb(var(--c-accent) / 0.5);
    border-radius: 3px;
    margin-right: 6px;
  }
  .slide-status .slide-layer-chip:empty {
    display: none;
  }
```

- [ ] **Step 4: Type-check + visual verify**

Run: `bunx tsc -p jsconfig.json`. Expected: PASS.

Reload. Toggle the "Edit Background" button on — chip reads `BACKGROUND` in the statusbar with an accent-tinted outline. Toggle off — chip disappears. Navigate cards — chip persists (it tracks editLayer, not card).

- [ ] **Step 5: Commit**

```bash
git add js/apps/slide/template.html js/apps/slide/index.js js/apps/slide/style.css js/apps/slide/author.js
git commit -m "feat(slide): show layer chip in statusbar while editing bg"
```

---

## Task 7: Play/present — dispatch button clicks across both layers

**Files:**
- Modify: `js/apps/slide/play.js`
- Modify: `js/apps/slide/present.js`

- [ ] **Step 1: Update play.js click handler to walk bg then card**

In `js/apps/slide/play.js`, find:

```javascript
  // Card-level click: fire button links.
  const onClick = (/** @type {MouseEvent} */ e) => {
    const target = /** @type {HTMLElement | null} */ (e.target);
    const btnEl = target?.closest('.slide-obj-button');
    if (!btnEl) return;
    const id = /** @type {HTMLElement} */ (btnEl).dataset.id;
    const obj = stack.cards[stack.current].objects.find(o => o.id === id);
    if (!obj?.link) return;
```

Replace with:

```javascript
  // Click: fire button links. Buttons may live on the card layer OR the
  // background layer; look in both. data-layer disambiguates so we don't
  // hit a same-id collision (very unlikely with `obj-` randoms but cheap
  // to be precise).
  const onClick = (/** @type {MouseEvent} */ e) => {
    const target = /** @type {HTMLElement | null} */ (e.target);
    const btnEl = /** @type {HTMLElement | null} */ (target?.closest('.slide-obj-button'));
    if (!btnEl) return;
    const id    = btnEl.dataset.id;
    const layer = btnEl.dataset.layer;
    const card  = stack.cards[stack.current];
    const objs  = layer === 'bg' ? bgForCard(stack, card).objects : card.objects;
    const obj   = objs.find(o => o.id === id);
    if (!obj?.link) return;
```

- [ ] **Step 2: Update present.js click handler the same way**

In `js/apps/slide/present.js`, find:

```javascript
  card.addEventListener('click', (e) => {
    const btnEl = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.slide-obj-button'));
    if (!btnEl) return;
    const obj = stack.cards[idx].objects.find(o => o.id === btnEl.dataset.id);
    if (!obj?.link) return;
```

Replace with:

```javascript
  card.addEventListener('click', (e) => {
    const btnEl = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.slide-obj-button'));
    if (!btnEl) return;
    const layer = btnEl.dataset.layer;
    const c     = stack.cards[idx];
    const objs  = layer === 'bg' ? bgForCard(stack, c).objects : c.objects;
    const obj   = objs.find(o => o.id === btnEl.dataset.id);
    if (!obj?.link) return;
```

- [ ] **Step 3: Type-check**

Run: `bunx tsc -p jsconfig.json`
Expected: PASS.

- [ ] **Step 4: Visual verification**

Reload.

1. With layer toggle ON, place a Button on the bg layer. Double-click it → label "Home", link = "First card".
2. Layer toggle OFF.
3. Navigate to Card 3 (some non-first card). You should SEE the Home button (rendered from the bg layer, dimmed in author mode).
4. Click the Play button. In Play mode, click the Home button → jumps to Card 1. ✓
5. Press Escape, click Present (fullscreen). Navigate forward. Click Home button → jumps to Card 1.
6. Press Escape to exit Present.

- [ ] **Step 5: Commit**

```bash
git add js/apps/slide/play.js js/apps/slide/present.js
git commit -m "feat(slide): play+present fire bg-layer button links"
```

---

## Task 8: Update the original Slide app plan

**Files:**
- Modify: `docs/superpowers/plans/2026-05-24-slide-app.md`

- [ ] **Step 1: Remove "Backgrounds" from the Out-of-Scope list**

In `docs/superpowers/plans/2026-05-24-slide-app.md`, find:

```markdown
## Out of Scope for v1 (record so future-you knows what was deferred)

- **Backgrounds** — HyperCard's shared layer across multiple cards.
- **HyperTalk scripting** — buttons only trigger pre-defined link kinds.
```

Replace with:

```markdown
## Out of Scope for v1 (record so future-you knows what was deferred)

- ~~**Backgrounds** — HyperCard's shared layer across multiple cards.~~ Implemented; see `docs/superpowers/plans/2026-05-24-slide-backgrounds.md`.
- **HyperTalk scripting** — buttons only trigger pre-defined link kinds.
```

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/plans/2026-05-24-slide-app.md
git commit -m "docs(slide): mark backgrounds deferred-item as done"
```

---

## Self-Review

- [x] **Spec coverage:** Three brainstorm decisions are wired in:
  - "Multiple backgrounds, auto-grouped by adjacency" → Task 1 (`addCardAfter` inherits `bgId`) + Task 5 (`addBackgroundAfter` creates new bg + card).
  - "Mode toggle button in toolbar" → Task 3 (`.slide-bg-toggle` + `editLayer` state + CSS dimming) + Task 6 (statusbar layer chip).
  - "Paint pixels + objects on bg, no per-bg dimensions" → Task 1 (`Background = {id, paint, objects}`; dimensions stay on stack) + Task 2 (renderCard draws bg paint+objects under card) + Task 4 (paint tool routes to active layer) + Task 7 (bg button clicks fire).
  - Migration of v1 stacks → Task 1 `parseStack` synthesizes one empty bg and assigns all cards to it.
  - Bg cleanup on card delete → Task 1 `cleanupOrphanBgs` called from `deleteCard`.
- [x] **Placeholder scan:** No "TBD/TODO/implement later/etc". Every step has either complete code or an exact command + expected outcome.
- [x] **Type consistency:** `Background = {id, paint, objects}` is used identically in model.js, render.js, paint-tool.js, play.js, present.js. `bgForCard(stack, card)` signature matches in every call site. `editLayer: 'card' | 'bg'` matches everywhere on `_instance`. `data-layer="bg"|"card"` attribute is set in render.js and consumed in author.js, paint-tool.js, play.js, present.js. `currentLayer()` and `currentCard()` are distinct helpers in author.js with non-overlapping responsibilities.
- [x] **No `innerHTML`:** All DOM construction uses `createElement` + `replaceChildren` + `textContent` + `appendChild`. Template strings appear only in commit messages and tooltip text.
- [x] **CLAUDE.md compliance:** Uses `cb-toolbar`/`cb-statusbar` for chrome; uses `data-active`/`is-selected` (not `.selected`); cursors via `var(--cursor-*)` aren't introduced (paint-tool already handles its own crosshair via existing CSS). Per-app CSS lives in `@scope (cb-window[app="slide"])`. No cross-app imports. `px-` icons only — no emoji/text glyphs. Layer-toggle button's icon clash with New Background is addressed in Task 5 Step 1 by prefering `px-layers-plus` and noting the fallback.
- [x] **Verification scaled to project:** Each task ends with a manual visual reload-and-test step, not `pytest`. Type-check via `bunx tsc -p jsconfig.json` between tasks.
- [x] **Commits per logical unit:** 8 commits, one per task, each independently reviewable. Conventional-style `feat(slide):` / `docs(slide):` messages.
