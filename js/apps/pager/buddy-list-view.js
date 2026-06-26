// Buddy List window. Three collapsible groups (Online Now, Chat Rooms,
// Pager). Renders from the live presence roster + curated rooms +
// saved buddies. Right-click → context menu. Double-click → IM window.

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { tooltip } from "../../tooltip.js";
import { loadTemplate } from "../../template-loader.js";
import { current as currentIdentity } from "../../identity.js";
import { getRoster, getStatus, setStatus, TOPIC_PRESENCE_CHANGED } from "../../pager/presence.js";
import { on as busOn } from "../../bus.js";
import { activityProp } from "../../activity.js";
import { identiconImg, identiconSvg } from "../../identicon.js";
import { allBuddies, getBuddy, setBuddy, removeBuddy } from "./storage.js";
import { CURATED_ROOMS } from "./curated-rooms.js";
import { warningsFor } from "./storage.js";
import * as away from "./away-view.js";
import { openPopover, closePopover } from "./popover.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
// The window's shadow content root, captured in mount(). All body queries
// go through it — win.querySelector now only sees the light-DOM chrome.
let root = null;
let elements = null;
let mountPromise = null;
let onSignOff = null;
let onOpenIm = null;
let onOpenRoom = null;
let onOpenJoinChat = null;
let onOpenPrefs = null;
let onOpenGetInfo = null;
let onWarn = null;
let _unsubPresence = null;
let _unsubActivity = null;

const STATUS_COLOR = {
  available: "green",
  away: "yellow",
  idle: "yellow",
  invisible: "gray",
  offline: "gray",
};

function captureElements() {
  elements = {
    banner: root.querySelector(".cb-pager-buddy-list-banner"),
    selfIcon: root.querySelector(".cb-pager-self-icon"),
    selfName: root.querySelector(".cb-pager-self-name"),
    selfStat: root.querySelector(".cb-pager-self-status"),
    selfShare: root.querySelector(".cb-pager-self-sharing"),
    onlineGroup: root.querySelector('[data-group="online"]'),
    onlineList: root.querySelector('[data-group="online"] .cb-pager-group-list'),
    onlineCount: root.querySelector('[data-group="online"] .cb-pager-group-count'),
    roomsGroup: root.querySelector('[data-group="rooms"]'),
    roomsList: root.querySelector('[data-group="rooms"] .cb-pager-group-list'),
    roomsCount: root.querySelector('[data-group="rooms"] .cb-pager-group-count'),
    buddiesGroup: root.querySelector('[data-group="buddies"]'),
    buddiesList: root.querySelector('[data-group="buddies"] .cb-pager-group-list'),
    buddiesCount: root.querySelector('[data-group="buddies"] .cb-pager-group-count'),
    offlineGroup: root.querySelector('[data-group="offline"]'),
    offlineList: root.querySelector('[data-group="offline"] .cb-pager-group-list'),
    offlineCount: root.querySelector('[data-group="offline"] .cb-pager-group-count'),
    btnIm: root.querySelector(".cb-pager-bl-im"),
    btnChat: root.querySelector(".cb-pager-bl-chat"),
    btnScripts: root.querySelector(".cb-pager-bl-scripts"),
    btnPrefs: root.querySelector(".cb-pager-bl-prefs"),
    btnSignoff: root.querySelector(".cb-pager-bl-signoff"),
  };
  root.querySelectorAll(".cb-pager-group-header").forEach((h) => {
    h.addEventListener("click", () => {
      h.parentElement.classList.toggle("collapsed");
    });
  });
  // These footer buttons live in the shadow root, so the global
  // data-tooltip scraper can't see them — wire each tooltip directly.
  tooltip(elements.btnIm, "Send Instant Message");
  tooltip(elements.btnChat, "Join a Chat");
  tooltip(elements.btnScripts, "Scripts");
  tooltip(elements.btnPrefs, "Preferences");
  tooltip(elements.btnSignoff, "Sign Off");
  // Double-click your own name/icon to IM yourself — same gesture as a
  // buddy row; the message round-trips through the network loopback.
  for (const el of [elements.selfName, elements.selfIcon]) {
    if (!el) continue;
    tooltip(el, "Message yourself");
    el.addEventListener("dblclick", () => onOpenIm && onOpenIm(currentIdentity().signingPubkey));
  }
}

async function warnLevelFor(pubkey) {
  const records = await warningsFor(pubkey);
  const now = Date.now();
  let level = 0;
  for (const r of records) {
    const ageHours = (now - r.ts) / 3_600_000;
    if (ageHours >= 10) continue;
    const decayed = 10 * Math.max(0, 1 - ageHours / 10);
    level += decayed;
  }
  return Math.min(100, Math.round(level));
}

async function renderBuddyRow(target, listEl, options = {}) {
  const li = document.createElement("li");
  li.className = "cb-pager-buddy-row";
  li.dataset.pubkey = target.pubkey;
  if (target.peerId) li.dataset.peerId = target.peerId;

  const icon = identiconImg(target.pubkey, 16, target.screenName || "");
  icon.classList.add("cb-pager-buddy-icon");
  li.appendChild(icon);

  const statusDot = document.createElement("span");
  statusDot.className =
    "cb-pager-status-dot cb-pager-status-" + (STATUS_COLOR[target.status] || "gray");
  li.appendChild(statusDot);

  const textWrap = document.createElement("div");
  textWrap.className = "cb-pager-buddy-text";
  const name = document.createElement("span");
  name.className = "cb-pager-buddy-name";
  name.textContent = target.screenName || "(unknown)";
  textWrap.appendChild(name);
  if (target.nowPlaying) {
    const a = document.createElement("span");
    a.className = "cb-pager-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-music";
    a.appendChild(ic);
    a.appendChild(document.createTextNode(" " + target.nowPlaying));
    textWrap.appendChild(a);
  }
  if (target.playingGame) {
    const a = document.createElement("span");
    a.className = "cb-pager-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-gamepad";
    a.appendChild(ic);
    a.appendChild(document.createTextNode(" " + target.playingGame));
    textWrap.appendChild(a);
  }
  li.appendChild(textWrap);

  const warn = await warnLevelFor(target.pubkey);
  if (warn > 0) {
    const badge = document.createElement("span");
    badge.className = "cb-pager-warn-badge";
    badge.textContent = warn + "%";
    li.appendChild(badge);
    if (warn >= 60) name.classList.add("cb-pager-warned");
  }

  if (options.greyed) li.classList.add("cb-pager-offline-row");
  if (target.awayMsg) li.title = target.awayMsg;

  li.addEventListener("dblclick", () => onOpenIm && onOpenIm(target.pubkey));
  li.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, target);
  });
  li.addEventListener("click", () => {
    listEl.querySelectorAll(".is-selected").forEach((el) => el.classList.remove("is-selected"));
    li.classList.add("is-selected");
  });

  listEl.appendChild(li);
}

function renderRoomRow(slug, info, count) {
  const li = document.createElement("li");
  li.className = "cb-pager-room-row";
  li.dataset.slug = slug;
  const icon = document.createElement("span");
  icon.className = "cb-pager-room-icon px-icon " + (info.isPrivate ? "px-lock" : "px-hash");
  li.appendChild(icon);
  const name = document.createElement("span");
  name.className = "cb-pager-room-name";
  name.textContent = info.label || slug;
  li.appendChild(name);
  if (count) {
    const badge = document.createElement("span");
    badge.className = "cb-pager-room-count";
    badge.textContent = "(" + count + ")";
    li.appendChild(badge);
  }
  li.addEventListener("dblclick", () => onOpenRoom && onOpenRoom(slug, info));
  return li;
}

async function openContextMenu(x, y, target) {
  // Toggle the add/remove item based on the current saved-buddy state.
  // A blocked record is still "saved" but we treat it as not-a-buddy
  // for this menu — the Block / Unblock toggle is a separate flow.
  const existing = await getBuddy(target.pubkey);
  const isBuddy = !!(existing && !existing.blocked);
  const items = [
    { label: "Send Instant Message", action: () => onOpenIm && onOpenIm(target.pubkey) },
    { label: "Get Info", action: () => onOpenGetInfo && onOpenGetInfo(target.pubkey) },
    { label: "Warn", action: () => onWarn && onWarn(target.pubkey) },
    isBuddy
      ? { label: "Remove Contact", action: () => removeBuddyAction(target) }
      : { label: "Add Contact", action: () => addBuddy(target) },
    { label: "Add to Address Book", action: () => addToAddressBook(target) },
    { label: "Block", action: () => blockBuddy(target) },
  ];
  const content = document.createElement("div");
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "cb-pager-context-item";
    el.textContent = it.label;
    el.addEventListener("click", () => {
      closePopover();
      it.action();
    });
    content.appendChild(el);
  }
  openPopover({ content, at: { x, y }, className: "cb-pager-context-menu" });
}

async function addBuddy(target) {
  await setBuddy(target.pubkey, {
    screenName: target.screenName,
    addedTs: Date.now(),
    notes: "",
    blocked: false,
  });
  render();
}

async function removeBuddyAction(target) {
  await removeBuddy(target.pubkey);
  render();
}

async function addToAddressBook(target) {
  const ab = await import("../../address-book.js");
  await ab.load();
  const existing = ab.findByBuddiesPubkey(target.pubkey);
  const card =
    existing ||
    (await ab.upsert({
      title: target.screenName || "(unnamed)",
      buddiesPubkey: target.pubkey,
      body: "",
    }));
  const { loadAppModule } = await import("../../app-registry.js");
  const cardsMod = await loadAppModule("cards");
  await cardsMod.show({ focusCardId: card.id });
}

async function blockBuddy(target) {
  await setBuddy(target.pubkey, {
    screenName: target.screenName,
    addedTs: Date.now(),
    notes: "",
    blocked: true,
  });
  render();
}

// Self-row "Sharing:" line. Mirrors what presence actually broadcasts to
// other peers (gated on the shareActivity pref) so it's visible to the
// user that this is being sent out, not just a local "now playing" badge.
function renderSelfSharing(id) {
  const slot = elements.selfShare;
  if (!slot) return;
  slot.replaceChildren();
  const shareActivity = id?.prefs?.shareActivity !== false;
  const { music, game } = activityProp.get();
  const musicTitle = shareActivity && music?.title ? music.title : "";
  const gameLabel = shareActivity && game?.label ? game.label : "";
  if (!musicTitle && !gameLabel) {
    slot.hidden = true;
    slot.title = "";
    return;
  }
  slot.hidden = false;
  slot.title = "Visible to other contacts";
  if (musicTitle) {
    const item = document.createElement("span");
    item.className = "cb-pager-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-music";
    item.appendChild(ic);
    item.appendChild(document.createTextNode(" " + musicTitle));
    slot.appendChild(item);
  }
  if (gameLabel) {
    const item = document.createElement("span");
    item.className = "cb-pager-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-gamepad";
    item.appendChild(ic);
    item.appendChild(document.createTextNode(" " + gameLabel));
    slot.appendChild(item);
  }
}

// Coalesce concurrent render() calls. renderImpl() yields on awaits
// (warnLevelFor, allBuddies), and renderBuddyRow appendChilds AFTER its
// await — so two overlapping renders both append, producing duplicates.
// activityProp.on(render) in mount() fires render() synchronously during
// subscription, which then races show()'s `await render()` on every signon.
let renderInflight = null;
let renderDirty = false;

export function render() {
  if (renderInflight) {
    renderDirty = true;
    return renderInflight;
  }
  renderInflight = (async () => {
    try {
      do {
        renderDirty = false;
        await renderImpl();
      } while (renderDirty);
    } finally {
      renderInflight = null;
    }
  })();
  return renderInflight;
}

async function renderImpl() {
  if (!elements) return;
  const id = currentIdentity();
  if (id) {
    elements.selfName.textContent = id.screenName;
    elements.selfStat.value = getStatus();
    identiconSvg(id.signingPubkey, 20).then((svg) => {
      elements.selfIcon.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    });
  }

  renderSelfSharing(id);

  const roster = getRoster();
  const myPubkey = id?.signingPubkey;
  const visible = roster.filter(
    (r) => r.pubkey !== myPubkey && r.status !== "invisible" && r.status !== "offline",
  );

  // Online Now
  elements.onlineList.replaceChildren();
  elements.onlineCount.textContent = visible.length ? `(${visible.length})` : "";
  for (const peer of visible) await renderBuddyRow(peer, elements.onlineList);
  elements.onlineGroup.hidden = visible.length === 0;

  // Chat Rooms — curated always shown, plus any active ones from roster.rooms
  const seenRooms = new Set();
  elements.roomsList.replaceChildren();
  for (const [slug, info] of Object.entries(CURATED_ROOMS)) {
    const count = roster.filter((r) => (r.rooms || []).includes(slug)).length;
    elements.roomsList.appendChild(renderRoomRow(slug, info, count));
    seenRooms.add(slug);
  }
  const activeRooms = new Map();
  for (const r of roster) {
    for (const slug of r.rooms || []) {
      if (seenRooms.has(slug)) continue;
      activeRooms.set(slug, (activeRooms.get(slug) || 0) + 1);
    }
  }
  for (const [slug, count] of activeRooms) {
    elements.roomsList.appendChild(renderRoomRow(slug, { label: slug, isPrivate: false }, count));
  }
  elements.roomsCount.textContent = "";
  elements.roomsGroup.hidden = seenRooms.size === 0 && activeRooms.size === 0;

  // Pager (saved) — split into online + offline subsections.
  const saved = await allBuddies();
  elements.buddiesList.replaceChildren();
  elements.offlineList.replaceChildren();
  let onlineCount = 0;
  let offlineCount = 0;
  for (const b of saved) {
    if (b.blocked) continue;
    const peer = visible.find((p) => p.pubkey === b.pubkey);
    if (peer) {
      await renderBuddyRow(peer, elements.buddiesList);
      onlineCount++;
    } else {
      await renderBuddyRow(
        { pubkey: b.pubkey, screenName: b.screenName, status: "offline" },
        elements.offlineList,
        { greyed: true },
      );
      offlineCount++;
    }
  }
  elements.buddiesCount.textContent = onlineCount ? `(${onlineCount})` : "";
  elements.offlineCount.textContent = offlineCount ? `(${offlineCount})` : "";
  // Hide each saved-buddies group when it has no rows.
  elements.buddiesGroup.hidden = onlineCount === 0;
  elements.offlineGroup.hidden = offlineCount === 0;
}

export function showBanner(text, kind = "info") {
  if (!elements) return;
  if (!text) {
    elements.banner.hidden = true;
    return;
  }
  elements.banner.hidden = false;
  elements.banner.textContent = text;
  elements.banner.className = "cb-pager-buddy-list-banner cb-pager-banner-" + kind;
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
export async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}
async function buildWindow() {
  win = await mountWindow({
    app: "pager",
    title: "Pager",
    minimized: true,
    noMaximize: true,
    // cb-window measures the body's intrinsic min-content size on
    // resize start — no hand-picked pixel floor required.
    minWidth: "content",
    minHeight: "content",
    isolated: true,
    // Tray-resident: × hides the buddy list so Pager stays signed on in the
    // background (re-show via the tray icon). Quit fully signs off. Per-peer
    // IM / chat windows tear themselves down on close (issue #90).
    onClose: hide,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/pager/template.html", "tpl-pager-buddy-list"),
    setup: (_win, contentRoot) => {
      root = contentRoot;
    },
  });
  // Desktop wants the compact AIM-style buddy list. On mobile we leave
  // the auto-maximize from app-mount intact so the list fills the screen.
  if (!isMobile()) {
    win.style.width = "240px";
    win.style.height = "420px";
  }
  captureElements();
  elements.btnSignoff.addEventListener("click", () => onSignOff && onSignOff());
  elements.btnIm.addEventListener("click", () => {
    const sel = root.querySelector(".cb-pager-buddy-row.is-selected");
    if (sel && onOpenIm) onOpenIm(sel.dataset.pubkey);
  });
  elements.btnChat.addEventListener("click", () => onOpenJoinChat && onOpenJoinChat());
  elements.btnScripts.addEventListener("click", async () => {
    const { openScriptsMenu } = await import("./scripts/menu.js");
    openScriptsMenu(elements.btnScripts);
  });
  elements.btnPrefs.addEventListener("click", () => onOpenPrefs && onOpenPrefs());
  elements.selfStat.addEventListener("change", () => {
    const v = elements.selfStat.value;
    if (v === "away") {
      // Don't flip to away yet — the dialog confirms + sets status itself.
      // Reset the dropdown back to current value so it tracks the actual
      // status if the user cancels the dialog.
      elements.selfStat.value = getStatus();
      away.open();
    } else {
      setStatus(v);
    }
  });
  _unsubPresence = busOn(TOPIC_PRESENCE_CHANGED, render);
  // Activity is a separate bus from presence — presence rebroadcasts on
  // activity change but doesn't fire TOPIC_PRESENCE_CHANGED, so the self
  // sharing row needs its own subscription to stay live.
  _unsubActivity = activityProp.on(render);
  return win;
}

export async function show() {
  await mount();
  await render();
  showWindowGroup(win);
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function isVisible() {
  return !!(win && !win.classList.contains("minimized"));
}

export function setCallbacks(cbs) {
  if (cbs.onSignOff) onSignOff = cbs.onSignOff;
  if (cbs.onOpenIm) onOpenIm = cbs.onOpenIm;
  if (cbs.onOpenRoom) onOpenRoom = cbs.onOpenRoom;
  if (cbs.onOpenJoinChat) onOpenJoinChat = cbs.onOpenJoinChat;
  if (cbs.onOpenPrefs) onOpenPrefs = cbs.onOpenPrefs;
  if (cbs.onOpenGetInfo) onOpenGetInfo = cbs.onOpenGetInfo;
  if (cbs.onWarn) onWarn = cbs.onWarn;
}
