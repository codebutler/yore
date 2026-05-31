// Buddy List window. Three collapsible groups (Online Now, Chat Rooms,
// Buddies). Renders from the live presence roster + curated rooms +
// saved buddies. Right-click → context menu. Double-click → IM window.
//
// Real pc-ui port: declarative tree of intent-shaped widgets (Box for
// grouping + chrome / per-group blocks / banner / footer, Label for
// self-name + group title text / counts, Icon for the chevron twisty
// + footer-action glyphs, Img for the self identicon, Button for the
// footer actions, Select for the status dropdown). The per-group
// <ul>-equivalent list slots stay as Boxes — the rows are volume-
// heavy DOM (identicon img + status dot + warn badges + activity
// icons), built by renderBuddyRow / renderRoomRow. The group lists
// are captured via ref so render() can replaceChildren them on each
// presence-changed pass. Singleton — kept the existing module-level
// win cache. Self panel uses the Select widget; everything else flows
// through `tooltip()` / `addEventListener`.

import { Box, Label, Icon, Img, Button, Select } from "pc-ui";
// The Solid universal renderer is imported under an alias because this
// module exports its own `render()` (the imperative redraw passed to the
// presence bus). The local `render` symbol stays the bus callback;
// `solidRender` is used in buildWindow() to mount the declarative shell.
import { render as solidRender } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { isMobile } from "../../mobile.js";
import { tooltip } from "../../tooltip.js";
import { current as currentIdentity } from "../../identity.js";
import { getRoster, getStatus, setStatus, TOPIC_PRESENCE_CHANGED } from "../../buddies/presence.js";
import { on as busOn } from "../../bus.js";
import { activityProp } from "../../activity.js";
import { identiconImg, identiconSvg } from "./identicon.js";
import { allBuddies, getBuddy, setBuddy, removeBuddy } from "./storage.js";
import { CURATED_ROOMS } from "./curated-rooms.js";
import { warningsFor } from "./storage.js";
import * as away from "./away-view.js";
import { openPopover, closePopover } from "./popover.js";
// Shared per-window stylesheet, adopted into this window's shadow root.
import { styleSheet } from "./index.js";

let win = null;
let mountPromise = null;
// Imperative element refs captured during the body render. All body
// queries route through these instead of win.querySelector (the body
// lives in a shadow root that the window element can't pierce).
/** @type {any} */
let elements = null;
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
  li.className = "cb-talk-buddy-row";
  li.dataset.pubkey = target.pubkey;
  if (target.peerId) li.dataset.peerId = target.peerId;

  const icon = identiconImg(target.pubkey, 16, target.screenName || "");
  icon.classList.add("cb-talk-buddy-icon");
  li.appendChild(icon);

  const statusDot = document.createElement("span");
  statusDot.className =
    "cb-talk-status-dot cb-talk-status-" + (STATUS_COLOR[target.status] || "gray");
  li.appendChild(statusDot);

  const textWrap = document.createElement("div");
  textWrap.className = "cb-talk-buddy-text";
  const name = document.createElement("span");
  name.className = "cb-talk-buddy-name";
  name.textContent = target.screenName || "(unknown)";
  textWrap.appendChild(name);
  if (target.nowPlaying) {
    const a = document.createElement("span");
    a.className = "cb-talk-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-music";
    a.appendChild(ic);
    a.appendChild(document.createTextNode(" " + target.nowPlaying));
    textWrap.appendChild(a);
  }
  if (target.playingGame) {
    const a = document.createElement("span");
    a.className = "cb-talk-buddy-activity";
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
    badge.className = "cb-talk-warn-badge";
    badge.textContent = warn + "%";
    li.appendChild(badge);
    if (warn >= 60) name.classList.add("cb-talk-warned");
  }

  if (options.greyed) li.classList.add("cb-talk-offline-row");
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
  li.className = "cb-talk-room-row";
  li.dataset.slug = slug;
  const icon = document.createElement("span");
  icon.className = "cb-talk-room-icon px-icon " + (info.isPrivate ? "px-lock" : "px-hash");
  li.appendChild(icon);
  const name = document.createElement("span");
  name.className = "cb-talk-room-name";
  name.textContent = info.label || slug;
  li.appendChild(name);
  if (count) {
    const badge = document.createElement("span");
    badge.className = "cb-talk-room-count";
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
      ? { label: "Remove Buddy", action: () => removeBuddyAction(target) }
      : { label: "Add Buddy", action: () => addBuddy(target) },
    { label: "Add to Address Book", action: () => addToAddressBook(target) },
    { label: "Block", action: () => blockBuddy(target) },
  ];
  const content = document.createElement("div");
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "cb-talk-context-item";
    el.textContent = it.label;
    el.addEventListener("click", () => {
      closePopover();
      it.action();
    });
    content.appendChild(el);
  }
  openPopover({ content, at: { x, y }, className: "cb-talk-context-menu" });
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
  const slot = elements?.selfShare;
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
  slot.title = "Visible to other buddies";
  if (musicTitle) {
    const item = document.createElement("span");
    item.className = "cb-talk-buddy-activity";
    const ic = document.createElement("span");
    ic.className = "px-icon px-music";
    item.appendChild(ic);
    item.appendChild(document.createTextNode(" " + musicTitle));
    slot.appendChild(item);
  }
  if (gameLabel) {
    const item = document.createElement("span");
    item.className = "cb-talk-buddy-activity";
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

  // Buddies (saved) — split into online + offline subsections.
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
  elements.banner.className = "cb-talk-buddy-list-banner cb-talk-banner-" + kind;
}

// Header click toggles the collapsed state of the parent group div.
function toggleGroup(e) {
  const header = /** @type {HTMLElement} */ (e.currentTarget);
  header.parentElement?.classList.toggle("collapsed");
}

// One collapsible group block (header + row container). The container
// is captured via the ref so render() can mutate its children
// directly. Header is a Box with onClick toggling the parent's
// .collapsed class; chevron is an Icon (was a px-icon-classed span).
function Group({ id, label, listRef, countRef, groupRef }) {
  return Box(
    {
      className: "cb-talk-group",
      "data-group": id,
      ref: (el) => {
        if (groupRef) groupRef(el);
      },
    },
    // Solid's universal insert drops leading pre-built element children
    // when mixed with string siblings via variadic args; wrap the
    // twist + label + count in a `() => [...]` array child so Solid
    // reconciles them as a fragment.
    Box(
      { className: "cb-talk-group-header", onClick: toggleGroup },
      () => [
        Icon({ name: "px-chevron-down", className: "cb-talk-group-twisty" }),
        " " + label + " ",
        Label({
          className: "cb-talk-group-count",
          text: "",
          ref: (el) => {
            if (countRef) countRef(el);
          },
        }),
      ],
    ),
    Box({
      className: "cb-talk-group-list",
      ref: (el) => {
        if (listRef) listRef(el);
      },
    }),
  );
}

function BuddyListBody({ els }) {
  return Box(
    { className: "cb-talk-buddy-list" },
    Box({
      className: "cb-talk-buddy-list-banner",
      hidden: true,
      ref: (el) => {
        els.banner = el;
      },
    }),
    Box(
      { className: "cb-talk-self" },
      // Self identicon — Img (catalog primitive for arbitrary <img>
      // with class/alt/width/height). The ref captures it so render()
      // can swap its `src` reactively after identiconSvg resolves.
      Img({
        className: "cb-talk-self-icon cb-talk-identicon",
        alt: "",
        width: 20,
        height: 20,
        ref: (el) => {
          els.selfIcon = el;
        },
      }),
      Box(
        { className: "cb-talk-self-info" },
        Box({
          className: "cb-talk-self-name",
          ref: (el) => {
            els.selfName = el;
            // Double-click to IM yourself — same gesture as a buddy
            // row; the message round-trips through the network loopback.
            tooltip(el, "Message yourself");
            el.addEventListener(
              "dblclick",
              () => onOpenIm && onOpenIm(currentIdentity().signingPubkey),
            );
          },
        }),
        Select({
          className: "cb-talk-self-status",
          options: [
            { value: "available", label: "Available" },
            { value: "away", label: "Away" },
            { value: "idle", label: "Idle" },
            { value: "invisible", label: "Invisible" },
          ],
          onChange: (v) => {
            if (v === "away") {
              // Don't flip to away yet — the dialog confirms + sets status
              // itself. Reset the dropdown back to current value so it
              // tracks the actual status if the user cancels the dialog.
              if (els.selfStat) els.selfStat.value = getStatus();
              away.open();
            } else {
              setStatus(v);
            }
          },
          ref: (el) => {
            els.selfStat = el;
          },
        }),
        Box({
          className: "cb-talk-self-sharing",
          hidden: true,
          ref: (el) => {
            els.selfShare = el;
          },
        }),
      ),
    ),
    Box(
      { className: "cb-talk-buddy-list-body" },
      Group({
        id: "online",
        label: "Online Now",
        groupRef: (el) => (els.onlineGroup = el),
        listRef: (el) => (els.onlineList = el),
        countRef: (el) => (els.onlineCount = el),
      }),
      Group({
        id: "rooms",
        label: "Rooms",
        groupRef: (el) => (els.roomsGroup = el),
        listRef: (el) => (els.roomsList = el),
        countRef: (el) => (els.roomsCount = el),
      }),
      Group({
        id: "buddies",
        label: "Buddies",
        groupRef: (el) => (els.buddiesGroup = el),
        listRef: (el) => (els.buddiesList = el),
        countRef: (el) => (els.buddiesCount = el),
      }),
      Group({
        id: "offline",
        label: "Offline",
        groupRef: (el) => {
          els.offlineGroup = el;
          // Initially hidden; renderImpl flips this when offline buddies exist.
          el.hidden = true;
        },
        listRef: (el) => (els.offlineList = el),
        countRef: (el) => (els.offlineCount = el),
      }),
    ),
    Box(
      { className: "cb-talk-buddy-list-foot" },
      Button(
        {
          className: "cb-talk-actionbtn cb-talk-bl-im",
          ariaLabel: "Send Instant Message",
          ref: (el) => {
            els.btnIm = el;
            tooltip(el, "Send Instant Message");
            el.addEventListener("click", () => {
              const sel = els.onlineList?.parentElement
                ?.closest(".cb-talk-buddy-list")
                ?.querySelector(".cb-talk-buddy-row.is-selected");
              if (sel && onOpenIm) onOpenIm(sel.dataset.pubkey);
            });
          },
        },
        Icon({ name: "px-message", size: 22 }),
      ),
      Button(
        {
          className: "cb-talk-actionbtn cb-talk-bl-chat",
          ariaLabel: "Join a Chat",
          ref: (el) => {
            els.btnChat = el;
            tooltip(el, "Join a Chat");
            el.addEventListener("click", () => onOpenJoinChat && onOpenJoinChat());
          },
        },
        Icon({ name: "px-users", size: 22 }),
      ),
      Button(
        {
          className: "cb-talk-actionbtn cb-talk-bl-prefs",
          ariaLabel: "Preferences",
          ref: (el) => {
            els.btnPrefs = el;
            tooltip(el, "Preferences");
            el.addEventListener("click", () => onOpenPrefs && onOpenPrefs());
          },
        },
        Icon({ name: "px-settings-cog", size: 22 }),
      ),
      Button(
        {
          className: "cb-talk-actionbtn cb-talk-bl-signoff",
          ariaLabel: "Sign Off",
          ref: (el) => {
            els.btnSignoff = el;
            tooltip(el, "Sign Off");
            el.addEventListener("click", () => onSignOff && onSignOff());
          },
        },
        Icon({ name: "px-logout", size: 22 }),
      ),
    ),
  );
}

// Concurrent open() calls share one mount (mountWindow is async; a bare
// win-guard races and double-mounts — the network-modal bug).
export async function mount() {
  if (win) return win;
  return (mountPromise ||= buildWindow());
}

async function buildWindow() {
  // Imperative-refs bag mutated by the body render's ref callbacks.
  // Single source of truth (this object), so the existing render() /
  // renderSelfSharing / showBanner helpers keep their elements.* shape.
  const els = /** @type {any} */ ({});
  win = await mountWindow({
    app: "buddies",
    title: "Buzz",
    minimized: true,
    noMaximize: true,
    // cb-window measures the body's intrinsic min-content size on
    // resize start — no hand-picked pixel floor required.
    minWidth: "content",
    minHeight: "content",
    isolated: true,
    styles: [styleSheet],
    body: () => {
      const container = document.createElement("div");
      container.style.display = "contents";
      return container;
    },
    setup: (mountedWin, root) => {
      const prevWin = activeWin.current;
      const prevCss = activeCss.current;
      activeWin.current = /** @type {any} */ (mountedWin);
      activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
      try {
        solidRender(() => BuddyListBody({ els }), root);
      } finally {
        activeWin.current = prevWin;
        activeCss.current = prevCss;
      }
      elements = els;
    },
  });
  // Desktop wants the compact AIM-style buddy list. On mobile we leave
  // the auto-maximize from app-mount intact so the list fills the screen.
  if (!isMobile()) {
    win.style.width = "240px";
    win.style.height = "420px";
  }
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
