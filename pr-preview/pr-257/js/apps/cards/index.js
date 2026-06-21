// Cards — Windows 1.0 Cardfile-style rolodex. Backed by js/address-book.js,
// which persists the deck to /Home/Library/Cards/Address Book and exposes lookup
// helpers other apps (Pager, Mail) can lazy-import.
//
// UI: toolbar (prev/next/jump-to-letter/add/delete) + left card list +
// right "paper card" editor (title input + body textarea). Edits debounce
// back to the deck (~250ms) and on blur. Left list is alphabetical
// (case-insensitive); the active card is highlighted.
//
// Keyboard: PageUp/PageDown and [ / ] navigate prev/next when the window
// is focused and the user isn't typing into an input. The cb-window
// dispatcher only delivers keys to us when we're the active window.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { isTextInput } from "../../keyboard.js";
import {
  load as loadAddressBook,
  save as saveAddressBook,
  TOPIC_ADDRESS_BOOK_CHANGED,
} from "../../address-book.js";
import { loadAppModule } from "../../app-registry.js";

// Pager's presence module is the source of "this pubkey is online right
// now." We import the module lazily (the topic name is a string we don't
// need the symbol for) and subscribe to TOPIC_PRESENCE_CHANGED via the
// bus. Cards still works if Pager hasn't been loaded — the set stays
// empty and dots all read grey.
const TOPIC_PRESENCE_CHANGED = "cb.pager.presence.changed";

const TITLE = "Cards";
const SAVE_DEBOUNCE_MS = 250;

// The current live instance set by create() / cleared by quit(). The
// module-level busOn handlers below gate on this so they no-op once
// the registry has dropped us (next create() rebuilds fresh state).
let currentInstance = null;

busOn(TOPIC_PRESENCE_CHANGED, () => {
  currentInstance?.refreshOnlineRoster();
});

// Flush on window close so an in-flight debounce doesn't lose keystrokes
// when the swap to real persistence happens. Harmless for the in-memory
// seed.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  currentInstance?.flushSaveForWin(win);
});

export function create() {
  let onlinePubkeys = new Set();
  // Per-window state. For this PR there's just one window; the map shape is
  // kept so multi-deck (per-file) becomes a drop-in extension later.
  const decks = new Map(); // key → { win, deck, activeId, els, saveTimer }

  async function refreshOnlineRoster() {
    try {
      const presence = await import("../../pager/presence.js");
      const next = new Set();
      for (const p of presence.getRoster()) {
        if (!p.pubkey) continue;
        if (p.status && p.status !== "available" && p.status !== "away" && p.status !== "idle")
          continue;
        next.add(p.pubkey.toLowerCase());
      }
      onlinePubkeys = next;
    } catch {
      onlinePubkeys = new Set();
    }
    for (const entry of decks.values()) renderOnlineState(entry);
  }

  function isOnline(pubkey) {
    return !!pubkey && onlinePubkeys.has(pubkey.toLowerCase());
  }

  function renderOnlineState(entry) {
    const card = activeCard(entry);
    entry.els.onlineDot.dataset.online = isOnline(card?.buddiesPubkey) ? "1" : "0";
    entry.els.onlineDot.title = isOnline(card?.buddiesPubkey) ? "online" : "offline";
    for (const li of entry.els.list.querySelectorAll("li[data-id]")) {
      const c = entry.deck.find((x) => x.id === li.dataset.id);
      const dot = li.querySelector(".cards-list-dot");
      if (!dot) continue;
      dot.dataset.online = isOnline(c?.buddiesPubkey) ? "1" : "0";
    }
  }

  function findWin() {
    return getSingletonWindow("cards");
  }

  function isVisible() {
    const w = findWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show(opts = {}) {
    await mountWindow({
      app: "cards",
      title: TITLE,
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 320,
      width: 640,
      height: 420,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/cards/template.html", "tpl-cards"),
      setup: buildDeckEntry,
    });
    const entry = decks.get("default");
    showWindowGroup(entry.win);
    if (opts.focusCardId) {
      const hit = entry.deck.find((c) => c.id === opts.focusCardId);
      if (hit) selectCard(entry, hit.id);
    }
    setTimeout(() => entry.els.titleInput?.focus(), 80);
  }

  function hide() {
    const w = findWin();
    if (w) {
      const entry = decks.get("default");
      if (entry) flushSave(entry);
      hideWindowGroup(w);
    }
  }

  function onQuit() {
    for (const entry of decks.values()) {
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      try {
        entry.unsubAddressBook?.();
      } catch {}
    }
    decks.clear();
    if (currentInstance === instance) currentInstance = null;
  }

  // Hook called from the module-level TOPIC_BEFORE_CLOSE handler.
  function flushSaveForWin(win) {
    for (const entry of decks.values()) {
      if (entry.win === win) {
        flushSave(entry);
        return;
      }
    }
  }

  async function buildDeckEntry(win, root) {
    const entry = {
      win,
      root,
      deck: [],
      activeId: null,
      saveTimer: null,
      els: {
        list: root.querySelector(".cards-list"),
        titleInput: root.querySelector(".cards-title"),
        textArea: root.querySelector(".cards-text"),
        jumpInput: root.querySelector(".cards-jump"),
        toolbar: root.querySelector(".cards-toolbar"),
        buddiesInput: root.querySelector(".cards-link-buddies"),
        mailInput: root.querySelector(".cards-link-mail"),
        onlineDot: root.querySelector(".cards-online-dot"),
        btnMail: root.querySelector(".cards-action-mail"),
        btnChat: root.querySelector(".cards-action-chat"),
        btnCopyB: root.querySelector(".cards-action-copy-b"),
        btnCopyM: root.querySelector(".cards-action-copy-m"),
      },
    };
    decks.set("default", entry);

    entry.deck = await loadAddressBook();
    if (entry.deck.length === 0) entry.deck = [makeBlankCard()];
    entry.activeId = sortedDeck(entry.deck)[0]?.id ?? null;

    wireToolbar(entry);
    wireEditor(entry);
    wireList(entry);
    win.setKeyHandler((e) => onKey(entry, e));

    // Refresh from the address book when another app mutates it. The bus
    // emit happens *after* persist(), so reloading is the simplest path.
    entry.unsubAddressBook = busOn(TOPIC_ADDRESS_BOOK_CHANGED, async () => {
      if (entry.suppressNextRefresh) {
        entry.suppressNextRefresh = false;
        return;
      }
      const next = await loadAddressBook();
      entry.deck = next.length ? next : [makeBlankCard()];
      if (!entry.deck.find((c) => c.id === entry.activeId)) {
        entry.activeId = sortedDeck(entry.deck)[0]?.id ?? null;
      }
      render(entry);
    });

    render(entry);
    // Best-effort initial roster pull — if Pager is already loaded, we
    // get the green dots on first paint; if not, we'll repaint when the
    // first TOPIC_PRESENCE_CHANGED fires.
    refreshOnlineRoster();
  }

  // ─────────────────────────────────────────────────────────────────────
  // Wiring
  // ─────────────────────────────────────────────────────────────────────

  function wireToolbar(entry) {
    entry.els.toolbar.addEventListener("toolbar-action", (e) => {
      const act = e.detail.act;
      if (act === "prev") navigate(entry, -1);
      else if (act === "next") navigate(entry, +1);
      else if (act === "add") addCard(entry);
      else if (act === "delete") deleteCard(entry);
    });

    entry.els.jumpInput.addEventListener("input", () => {
      const ch = (entry.els.jumpInput.value || "").slice(0, 1);
      if (!ch) return;
      jumpToLetter(entry, ch);
    });
    // Clear the jump field on Enter so it's obviously a one-shot.
    entry.els.jumpInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        entry.els.jumpInput.value = "";
        e.preventDefault();
      }
    });
  }

  function wireEditor(entry) {
    const { titleInput, textArea, buddiesInput, mailInput } = entry.els;
    titleInput.addEventListener("input", () => {
      const card = activeCard(entry);
      if (!card) return;
      card.title = titleInput.value;
      renderList(entry);
      scheduleSave(entry);
    });
    titleInput.addEventListener("blur", () => flushSave(entry));

    textArea.addEventListener("input", () => {
      const card = activeCard(entry);
      if (!card) return;
      card.body = textArea.value;
      scheduleSave(entry);
    });
    textArea.addEventListener("blur", () => flushSave(entry));

    wirePubkeyInput(entry, buddiesInput, "buddiesPubkey");
    wirePubkeyInput(entry, mailInput, "mailPubkey");
    wireActions(entry);
  }

  function wireActions(entry) {
    const { btnMail, btnChat, btnCopyB, btnCopyM } = entry.els;
    btnMail.addEventListener("click", () => sendMailAction(entry));
    btnChat.addEventListener("click", () => openChatAction(entry));
    btnCopyB.addEventListener("click", () => copyAction(entry, btnCopyB, "buddiesPubkey"));
    btnCopyM.addEventListener("click", () => copyAction(entry, btnCopyM, "mailPubkey"));
  }

  async function sendMailAction(entry) {
    const card = activeCard(entry);
    if (!card?.mailPubkey) return;
    flushSave(entry);
    const mod = await loadAppModule("mail");
    if (!mod.isVisible()) await mod.show();
    await mod.openCompose({ to: card.mailPubkey, toName: card.title || "" });
  }

  async function openChatAction(entry) {
    const card = activeCard(entry);
    if (!card?.buddiesPubkey) return;
    flushSave(entry);
    const mod = await loadAppModule("pager");
    if (!mod.isVisible()) await mod.show();
    if (typeof mod.openIm === "function") mod.openIm(card.buddiesPubkey);
  }

  async function copyAction(entry, btn, field) {
    const card = activeCard(entry);
    const pk = card?.[field];
    if (!pk) return;
    try {
      await navigator.clipboard.writeText(pk);
    } catch (e) {
      console.warn("[cards] clipboard:", e);
      return;
    }
    const orig = btn.textContent;
    btn.textContent = "Copied!";
    btn.disabled = true;
    setTimeout(() => {
      btn.textContent = orig;
      refreshActionButtons(entry);
    }, 1200);
  }

  function normalizePubkey(raw) {
    return (raw || "").trim().toLowerCase().replace(/\s+/g, "");
  }

  function isValidPubkey(hex) {
    return /^[0-9a-f]{64}$/.test(hex);
  }

  function wirePubkeyInput(entry, input, field) {
    input.addEventListener("input", () => {
      const card = activeCard(entry);
      if (!card) return;
      const norm = normalizePubkey(input.value);
      if (!norm) {
        delete card[field];
        input.classList.remove("invalid");
      } else if (isValidPubkey(norm)) {
        card[field] = norm;
        input.classList.remove("invalid");
      } else {
        input.classList.add("invalid");
      }
      refreshActionButtons(entry);
      scheduleSave(entry);
    });
    input.addEventListener("blur", () => {
      const card = activeCard(entry);
      if (!card) return flushSave(entry);
      const norm = normalizePubkey(input.value);
      input.value = norm;
      if (!norm) {
        delete card[field];
        input.classList.remove("invalid");
      } else if (isValidPubkey(norm)) {
        card[field] = norm;
        input.classList.remove("invalid");
      }
      refreshActionButtons(entry);
      flushSave(entry);
    });
  }

  function refreshActionButtons(entry) {
    const card = activeCard(entry);
    const hasB = !!card?.buddiesPubkey;
    const hasM = !!card?.mailPubkey;
    entry.els.btnMail.disabled = !hasM;
    entry.els.btnChat.disabled = !hasB;
    entry.els.btnCopyB.disabled = !hasB;
    entry.els.btnCopyM.disabled = !hasM;
  }

  function wireList(entry) {
    entry.els.list.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-id]");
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
    const idx = Math.max(
      0,
      sorted.findIndex((c) => c.id === entry.activeId),
    );
    const next = (idx + dir + sorted.length) % sorted.length;
    selectCard(entry, sorted[next].id);
  }

  function selectCard(entry, id) {
    flushSave(entry);
    entry.activeId = id;
    render(entry);
    // Don't steal focus from the user mid-type — only refocus if they
    // weren't already in a control (e.g. clicking the list pane). The
    // focused field lives in the shadow, so read the root's activeElement.
    const active = entry.root.activeElement;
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
    const idx = entry.deck.findIndex((c) => c.id === entry.activeId);
    if (idx >= 0) entry.deck.splice(idx + 1, 0, card);
    else entry.deck.push(card);
    entry.activeId = card.id;
    render(entry);
    scheduleSave(entry);
    entry.els.titleInput.focus();
    entry.els.titleInput.select();
  }

  function deleteCard(entry) {
    const idx = entry.deck.findIndex((c) => c.id === entry.activeId);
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
    const hit = sorted.find((c) => (c.title || "").trim().toLowerCase().startsWith(target));
    if (hit) selectCard(entry, hit.id);
  }

  // ─────────────────────────────────────────────────────────────────────
  // Keyboard
  // ─────────────────────────────────────────────────────────────────────

  function onKey(entry, e) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;

    if (e.key === "PageUp" || e.key === "[") {
      navigate(entry, -1);
      return true;
    }
    if (e.key === "PageDown" || e.key === "]") {
      navigate(entry, +1);
      return true;
    }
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
      const li = document.createElement("li");
      li.className = "empty-state cards-empty";
      li.textContent = "(no cards)";
      list.appendChild(li);
      return;
    }
    for (const card of sorted) {
      const li = document.createElement("li");
      li.dataset.id = card.id;
      if (card.buddiesPubkey) {
        const dot = document.createElement("span");
        dot.className = "cards-list-dot";
        dot.dataset.online = isOnline(card.buddiesPubkey) ? "1" : "0";
        li.appendChild(dot);
      }
      li.appendChild(document.createTextNode((card.title || "").trim() || "(untitled)"));
      if (card.id === entry.activeId) li.classList.add("is-active");
      list.appendChild(li);
    }
    // Keep the active row visible.
    const activeLi = list.querySelector("li.is-active");
    if (activeLi) activeLi.scrollIntoView({ block: "nearest" });
  }

  function renderEditor(entry) {
    const card = activeCard(entry);
    const { titleInput, textArea, buddiesInput, mailInput, onlineDot } = entry.els;
    if (!card) {
      titleInput.value = "";
      textArea.value = "";
      buddiesInput.value = "";
      mailInput.value = "";
      titleInput.disabled = true;
      textArea.disabled = true;
      buddiesInput.disabled = true;
      mailInput.disabled = true;
      onlineDot.dataset.tracked = "0";
      refreshActionButtons(entry);
      return;
    }
    titleInput.disabled = false;
    textArea.disabled = false;
    buddiesInput.disabled = false;
    mailInput.disabled = false;
    // Only write back if it changed, so we don't blow away the user's
    // selection/caret while they're typing.
    if (entry.root.activeElement !== titleInput && titleInput.value !== card.title) {
      titleInput.value = card.title || "";
    }
    if (entry.root.activeElement !== textArea && textArea.value !== card.body) {
      textArea.value = card.body || "";
    }
    if (
      entry.root.activeElement !== buddiesInput &&
      buddiesInput.value !== (card.buddiesPubkey || "")
    ) {
      buddiesInput.value = card.buddiesPubkey || "";
    }
    if (entry.root.activeElement !== mailInput && mailInput.value !== (card.mailPubkey || "")) {
      mailInput.value = card.mailPubkey || "";
    }
    buddiesInput.classList.remove("invalid");
    mailInput.classList.remove("invalid");
    onlineDot.dataset.tracked = card.buddiesPubkey ? "1" : "0";
    onlineDot.dataset.online = isOnline(card.buddiesPubkey) ? "1" : "0";
    onlineDot.title = isOnline(card.buddiesPubkey) ? "online" : "offline";
    refreshActionButtons(entry);
  }

  // ─────────────────────────────────────────────────────────────────────
  // Deck helpers
  // ─────────────────────────────────────────────────────────────────────

  function sortedDeck(deck) {
    return [...deck].sort((a, b) => {
      const at = (a.title || "").trim().toLowerCase();
      const bt = (b.title || "").trim().toLowerCase();
      if (at < bt) return -1;
      if (at > bt) return 1;
      return 0;
    });
  }

  function activeCard(entry) {
    return entry.deck.find((c) => c.id === entry.activeId) || null;
  }

  function makeBlankCard() {
    return { id: makeId(), title: "New Card", body: "" };
  }

  function makeId() {
    return "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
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
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    // We emit TOPIC_ADDRESS_BOOK_CHANGED on save; suppress our own re-load.
    entry.suppressNextRefresh = true;
    saveAddressBook(entry.deck).catch((err) => {
      entry.suppressNextRefresh = false;
      console.error("[cards] save failed:", err);
    });
  }

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──

  async function openContact({ pubkey }) {
    const norm = normalizePubkey(pubkey);
    await show();
    const entry = decks.get("default");
    const hit = entry.deck.find((c) => c.buddiesPubkey === norm || c.mailPubkey === norm);
    if (hit) selectCard(entry, hit.id);
    return hit ? hit.id : null;
  }

  async function addContact(args) {
    const card = makeBlankCard();
    if (args.name) card.title = args.name;
    if (typeof args.body === "string") card.body = args.body;
    for (const field of ["buddiesPubkey", "mailPubkey"]) {
      const norm = normalizePubkey(args[field]);
      if (!norm) continue;
      if (!isValidPubkey(norm)) {
        const err = new Error(`${field} must be 64 hex chars`);
        /** @type {any} */ (err).code = "BAD_ARGS";
        throw err;
      }
      card[field] = norm;
    }
    const entry = decks.get("default");
    if (entry) {
      // Window open — mutate the live deck so the list repaints, and let
      // the normal save path persist (suppressing the self-refresh).
      entry.deck.push(card);
      entry.activeId = card.id;
      render(entry);
      flushSave(entry);
    } else {
      const deck = await loadAddressBook();
      deck.push(card);
      await saveAddressBook(deck);
    }
    return card.id;
  }

  const instance = {
    show,
    hide,
    isVisible,
    onQuit,
    // Declared verbs (manifest `verbs:` block).
    openContact,
    addContact,
    // Internal hooks used by the module-level bus subscribers.
    refreshOnlineRoster,
    flushSaveForWin,
  };
  currentInstance = instance;
  return instance;
}
