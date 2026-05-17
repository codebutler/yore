// Cards — Windows 1.0 Cardfile-style rolodex. A single in-memory deck per window
// for now; the seed data + load/save calls are isolated in a "VFS adapter"
// section at the bottom of this file so wiring up real per-file persistence
// later is a localized change (one read, one write, one followById).
//
// UI: toolbar (prev/next/jump-to-letter/add/delete) + left card list +
// right "paper card" editor (title input + body textarea). Edits debounce
// back to the deck (~250ms) and on blur. Left list is alphabetical
// (case-insensitive); the active card is highlighted.
//
// Keyboard: PageUp/PageDown and [ / ] navigate prev/next when the window
// is focused and the user isn't typing into an input. The cb-window
// dispatcher only delivers keys to us when we're the active window.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { isTextInput } from '../../keyboard.js';

const TITLE = 'Cards';
const SAVE_DEBOUNCE_MS = 250;

// Per-window state. For this PR there's just one window; the map shape is
// kept so multi-deck (per-file) becomes a drop-in extension later.
const decks = new Map(); // key → { win, deck, activeId, els, saveTimer }

let mountPromise = null;

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = findWin();
  return !!(w && !w.classList.contains('minimized'));
}

export async function show() {
  const entry = await ensureMounted();
  showWindowGroup(entry.win);
  // Focus the title input so the user can immediately start editing the
  // current card.
  setTimeout(() => entry.els.titleInput?.focus(), 80);
}

export function hide() {
  const w = findWin();
  if (w) {
    const entry = decks.get('default');
    if (entry) flushSave(entry);
    hideWindowGroup(w);
  }
}

function ensureMounted() {
  if (!mountPromise) mountPromise = buildWindow();
  return mountPromise;
}

async function buildWindow() {
  const win = await mountApp({
    app: 'cards',
    title: TITLE,
    minimized: true,
    minWidth: 480,
    minHeight: 320,
    body: () => loadTemplate('js/apps/cards/template.html', 'tpl-cards'),
  });

  // Match snake's pattern: only set initial size if a prior layout pass
  // hasn't already pinned one. 640×420 leaves room for the 180px list +
  // a comfortable editor without dominating the desktop.
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '420px';

  const entry = {
    win,
    deck: [],
    activeId: null,
    saveTimer: null,
    els: {
      list:        win.querySelector('.cards-list'),
      titleInput:  win.querySelector('.cards-title'),
      textArea:    win.querySelector('.cards-text'),
      jumpInput:   win.querySelector('.cards-jump'),
      toolbar:     win.querySelector('.cards-toolbar'),
    },
  };
  decks.set('default', entry);

  // Load initial deck through the VFS adapter (currently the in-memory seed).
  entry.deck = await vfsLoadDeck();
  if (entry.deck.length === 0) entry.deck = [makeBlankCard()];
  entry.activeId = sortedDeck(entry.deck)[0]?.id ?? null;

  wireToolbar(entry);
  wireEditor(entry);
  wireList(entry);
  win.setKeyHandler((e) => onKey(entry, e));

  render(entry);
  return entry;
}

// ─────────────────────────────────────────────────────────────────────
// Wiring
// ─────────────────────────────────────────────────────────────────────

function wireToolbar(entry) {
  entry.els.toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('button.cards-btn');
    if (!b) return;
    const action = b.dataset.action;
    if (action === 'prev')   navigate(entry, -1);
    else if (action === 'next')   navigate(entry, +1);
    else if (action === 'add')    addCard(entry);
    else if (action === 'delete') deleteCard(entry);
  });

  entry.els.jumpInput.addEventListener('input', () => {
    const ch = (entry.els.jumpInput.value || '').slice(0, 1);
    if (!ch) return;
    jumpToLetter(entry, ch);
  });
  // Clear the jump field on Enter so it's obviously a one-shot.
  entry.els.jumpInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      entry.els.jumpInput.value = '';
      e.preventDefault();
    }
  });
}

function wireEditor(entry) {
  const { titleInput, textArea } = entry.els;
  titleInput.addEventListener('input', () => {
    const card = activeCard(entry);
    if (!card) return;
    card.title = titleInput.value;
    renderList(entry); // keep left pane in sync as the user types
    scheduleSave(entry);
  });
  titleInput.addEventListener('blur', () => flushSave(entry));

  textArea.addEventListener('input', () => {
    const card = activeCard(entry);
    if (!card) return;
    card.body = textArea.value;
    scheduleSave(entry);
  });
  textArea.addEventListener('blur', () => flushSave(entry));
}

function wireList(entry) {
  entry.els.list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    selectCard(entry, li.dataset.id);
  });
}

// ─────────────────────────────────────────────────────────────────────
// Actions
// ─────────────────────────────────────────────────────────────────────

function navigate(entry, dir) {
  flushSave(entry);
  const sorted = sortedDeck(entry.deck);
  if (sorted.length === 0) return;
  const idx = Math.max(0, sorted.findIndex(c => c.id === entry.activeId));
  const next = (idx + dir + sorted.length) % sorted.length;
  selectCard(entry, sorted[next].id);
}

function selectCard(entry, id) {
  flushSave(entry);
  entry.activeId = id;
  render(entry);
  // Don't steal focus from the user mid-type — only refocus if they
  // weren't already in a control (e.g. clicking the list pane).
  const active = entry.win.contains(document.activeElement) ? document.activeElement : null;
  if (!active || (active !== entry.els.titleInput && active !== entry.els.textArea)) {
    entry.els.titleInput.focus();
    entry.els.titleInput.select();
  }
}

function addCard(entry) {
  flushSave(entry);
  const card = makeBlankCard();
  // Insert "right after the current" in storage order. Sort-order in the
  // list is alphabetical regardless — but storage order is what we save
  // and what `right after current` is meaningful against.
  const idx = entry.deck.findIndex(c => c.id === entry.activeId);
  if (idx >= 0) entry.deck.splice(idx + 1, 0, card);
  else entry.deck.push(card);
  entry.activeId = card.id;
  render(entry);
  scheduleSave(entry);
  entry.els.titleInput.focus();
  entry.els.titleInput.select();
}

function deleteCard(entry) {
  const idx = entry.deck.findIndex(c => c.id === entry.activeId);
  if (idx < 0) return;
  // If this is the last card, replace it with a fresh blank rather than
  // emptying the deck — matches the spec and keeps the editor usable.
  if (entry.deck.length === 1) {
    const fresh = makeBlankCard();
    entry.deck = [fresh];
    entry.activeId = fresh.id;
  } else {
    entry.deck.splice(idx, 1);
    // Pick a sensible neighbor by sorted order.
    const sorted = sortedDeck(entry.deck);
    const pick = sorted[Math.min(idx, sorted.length - 1)] || sorted[0];
    entry.activeId = pick ? pick.id : null;
  }
  render(entry);
  scheduleSave(entry);
}

function jumpToLetter(entry, ch) {
  const target = ch.toLowerCase();
  const sorted = sortedDeck(entry.deck);
  const hit = sorted.find(c => (c.title || '').trim().toLowerCase().startsWith(target));
  if (hit) selectCard(entry, hit.id);
}

// ─────────────────────────────────────────────────────────────────────
// Keyboard
// ─────────────────────────────────────────────────────────────────────

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;

  if (e.key === 'PageUp'   || e.key === '[') { navigate(entry, -1); return true; }
  if (e.key === 'PageDown' || e.key === ']') { navigate(entry, +1); return true; }
  return false;
}

// ─────────────────────────────────────────────────────────────────────
// Render
// ─────────────────────────────────────────────────────────────────────

function render(entry) {
  renderList(entry);
  renderEditor(entry);
}

function renderList(entry) {
  const list = entry.els.list;
  const sorted = sortedDeck(entry.deck);
  // Clear via DOM rather than innerHTML — pure structural reset, no
  // untrusted content involved, but keeps the linter quiet.
  while (list.firstChild) list.removeChild(list.firstChild);
  if (sorted.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-state cards-empty';
    li.textContent = '(no cards)';
    list.appendChild(li);
    return;
  }
  for (const card of sorted) {
    const li = document.createElement('li');
    li.dataset.id = card.id;
    li.textContent = (card.title || '').trim() || '(untitled)';
    if (card.id === entry.activeId) li.classList.add('is-active');
    list.appendChild(li);
  }
  // Keep the active row visible.
  const activeLi = list.querySelector('li.is-active');
  if (activeLi) activeLi.scrollIntoView({ block: 'nearest' });
}

function renderEditor(entry) {
  const card = activeCard(entry);
  const { titleInput, textArea } = entry.els;
  if (!card) {
    titleInput.value = '';
    textArea.value  = '';
    titleInput.disabled = true;
    textArea.disabled   = true;
    return;
  }
  titleInput.disabled = false;
  textArea.disabled   = false;
  // Only write back if it changed, so we don't blow away the user's
  // selection/caret while they're typing.
  if (document.activeElement !== titleInput && titleInput.value !== card.title) {
    titleInput.value = card.title || '';
  }
  if (document.activeElement !== textArea && textArea.value !== card.body) {
    textArea.value = card.body || '';
  }
}

// ─────────────────────────────────────────────────────────────────────
// Deck helpers
// ─────────────────────────────────────────────────────────────────────

function sortedDeck(deck) {
  return [...deck].sort((a, b) => {
    const at = (a.title || '').trim().toLowerCase();
    const bt = (b.title || '').trim().toLowerCase();
    if (at < bt) return -1;
    if (at > bt) return  1;
    return 0;
  });
}

function activeCard(entry) {
  return entry.deck.find(c => c.id === entry.activeId) || null;
}

function makeBlankCard() {
  return { id: makeId(), title: 'New Card', body: '' };
}

function makeId() {
  return 'c_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ─────────────────────────────────────────────────────────────────────
// Save plumbing — debounce + flush. Routes everything through the VFS
// adapter below so the eventual real-persistence swap is one-spot.
// ─────────────────────────────────────────────────────────────────────

function scheduleSave(entry) {
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  vfsSaveDeck(entry.deck).catch(err => console.error('[cards] save failed:', err));
}

// Flush on window close so an in-flight debounce doesn't lose keystrokes
// when the swap to real persistence happens. Harmless for the in-memory
// seed.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const entry of decks.values()) {
    if (entry.win === win) { flushSave(entry); return; }
  }
});

// ═════════════════════════════════════════════════════════════════════
// VFS adapter — TODO: real integration
// ═════════════════════════════════════════════════════════════════════
//
// Today this app runs against an in-memory seed deck. The eventual VFS
// shape (mirrors how notes/index.js handles 'doc' files) will be:
//
//   - show(path)            opens (or focuses) the deck at `path`. Resolve
//                           path → inode id via vfsStat; create lazily
//                           with vfsWrite if missing (default record:
//                           { type: 'card', creator: 'cards', cards: [] }).
//                           Key `decks` by inode id, not path, so renames
//                           "just work" via followById (see notes for the
//                           pattern).
//   - openFile(entry)       file-handler hook from file-opener.js.
//   - vfsLoadDeck(id)       readById(id) → record.cards || []
//   - vfsSaveDeck(id, deck) writeById(id, { type: 'card',
//                                            creator: 'cards',
//                                            cards: deck })
//   - followById(id, {…})   onPath → relabel titlebar; onGone → close.
//
// Registry-side: opens: ['card'], creates: [{ label: 'Cards',
// type: 'card', defaultName: 'New Cards', defaultRecord: {
// type: 'card', creator: 'cards', cards: [] } }]. See app-registry.js
// notes entry for the canonical shape.
//
// Until then, vfsLoadDeck() returns the seed and vfsSaveDeck() is a no-op.

async function vfsLoadDeck(/* id */) {
  // TODO: VFS integration — replace with `readById(id)` once decks are files.
  return seedDeck();
}

async function vfsSaveDeck(/* deck, id */) {
  // TODO: VFS integration — replace with `writeById(id, { type:'card', … })`.
  // Intentional no-op for now.
}

function seedDeck() {
  // Six rolodex-style entries so first launch has something to play with.
  // Phone-numbers and addresses are obviously fake.
  return [
    { id: makeId(), title: 'Ada Lovelace',
      body: '+44 20 7946 0958\nAnalytical Engine consultancy\n10 St James\'s Square, London' },
    { id: makeId(), title: 'Grace Hopper',
      body: '(202) 555-0144\nCOBOL · Compilers\nDC office — back wall, by the nanosecond' },
    { id: makeId(), title: 'Hedy Lamarr',
      body: '(310) 555-0173\nFrequency-hopping spread spectrum\nLeave message w/ studio' },
    { id: makeId(), title: 'Margaret Hamilton',
      body: '(617) 555-0102\nMIT Instrumentation Lab\nAsk re: priority displays + the LM' },
    { id: makeId(), title: 'Radia Perlman',
      body: '(781) 555-0119\nSpanning Tree / network protocols\nBest reached by email' },
    { id: makeId(), title: 'Shafi Goldwasser',
      body: '(617) 555-0167\nCryptography · zero-knowledge\nMIT CSAIL — Stata Center' },
  ];
}
