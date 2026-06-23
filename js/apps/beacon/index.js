// js/apps/beacon/index.js
// Beacon — a P2P feed reader (old-school RSS metaphor, no web feeds).
// A "feed" is a peer's Ed25519 pubkey; subscribing means following that
// pubkey. Posts are signed events broadcast to online followers and
// backfilled to offline ones on reconnect. Three-pane reader: subscription
// sidebar, headline list, reading pane. You can also publish to your own
// feed.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import {
  start as netStart,
  stop as netStop,
  post as netPost,
  backfillFrom as netBackfillFrom,
} from "../../beacon/net.js";
import {
  getSubs,
  subscribe as doSubscribe,
  unsubscribe as doUnsubscribe,
  TOPIC_SUBS_CHANGED,
} from "../../beacon/subs.js";
import {
  getSeen,
  getReadIds,
  markRead as storeMarkRead,
  markUnread as storeMarkUnread,
  markManyRead,
  deleteMyEvent,
} from "../../beacon/store.js";
import { promptDialog, alertDialog, confirmDialog } from "../../dialog.js";
import { openContextMenu } from "../../context-menu.js";
import { mdToHtml, wrapMarkdownHtml } from "../../markdown.js";
import { on as busOn } from "../../bus.js";
import { current } from "../../identity.js";
import { now } from "../../time.js";
import { networkState } from "../../network/index.js";
import { toExternalLink } from "../../url-schemes.js";
import * as tray from "../../taskbar/tray.js";

const APP_ID = "beacon";
const TRAY_ID = "beacon";

export function create() {
  let win = null;
  let root = null;

  const knownEvents = new Map(); // id -> event
  const backfilled = new Set(); // pubkeys backfilled this session

  let subs = []; // [{ pubkey, title, addedAt }]
  let subSet = new Set(); // pubkeys subscribed
  let rosterRef = []; // online peers
  let readIds = new Set(); // post ids already opened
  let selectedFeed = "all"; // 'all' | 'mine' | '<pubkey>'
  let selectedPostId = null;
  let netStarted = false;
  let netOff = null; // networkState unsubscribe

  const cleanups = [];

  // ---- identity / naming helpers ------------------------------------
  function myPubkey() {
    const c = current();
    return c ? c.signingPubkey : null;
  }
  function shortPubkey(pk) {
    return pk ? pk.slice(0, 8) : "????????";
  }
  function nameForAuthor(pubkey) {
    const me = current();
    if (me && me.signingPubkey === pubkey) return me.screenName || "You";
    const r = rosterRef.find((x) => x.pubkey === pubkey);
    if (r && r.screenName) return r.screenName;
    const s = subs.find((x) => x.pubkey === pubkey);
    if (s && s.title) return s.title;
    return shortPubkey(pubkey);
  }
  function relTime(ts) {
    const secs = Math.max(0, Math.round((now().getTime() - ts) / 1000));
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
    return `${Math.floor(secs / 86400)}d`;
  }
  function fullTime(ts) {
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return "";
    }
  }

  // ---- feed selection / filtering -----------------------------------
  function eventsForFeed(feed) {
    const me = myPubkey();
    let list = [...knownEvents.values()];
    if (feed === "mine") {
      list = list.filter((e) => e.author === me);
    } else if (feed === "all") {
      list = list.filter((e) => e.author === me || subSet.has(e.author));
    } else if (feed === "public") {
      // Firehose: every post seen on the network, regardless of who you follow.
    } else {
      list = list.filter((e) => e.author === feed);
    }
    return list.sort((a, b) => b.ts - a.ts);
  }

  // Distinct authors we've ever seen on the network (from cached posts +
  // live presence), excluding ourselves — the auto-built feed directory.
  function discoveredFeeds() {
    const me = myPubkey();
    const seen = new Map(); // pubkey -> { pubkey, online }
    for (const e of knownEvents.values()) {
      if (e.author === me) continue;
      if (!seen.has(e.author)) seen.set(e.author, { pubkey: e.author, online: false });
    }
    for (const r of rosterRef) {
      if (r.pubkey === me) continue;
      const rec = seen.get(r.pubkey) || { pubkey: r.pubkey, online: false };
      rec.online = true;
      seen.set(r.pubkey, rec);
    }
    return [...seen.values()].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1; // online first
      return nameForAuthor(a.pubkey).localeCompare(nameForAuthor(b.pubkey));
    });
  }
  function unreadCountFor(feed) {
    return eventsForFeed(feed).filter((e) => !readIds.has(e.id)).length;
  }
  function totalUnread() {
    let n = 0;
    for (const e of knownEvents.values()) {
      if (readIds.has(e.id)) continue;
      if (e.author === myPubkey() || subSet.has(e.author)) n++;
    }
    return n;
  }

  // ---- rendering ----------------------------------------------------
  function renderSidebar() {
    if (!root) return;
    const sidebar = root.querySelector(".bc-sidebar");
    if (!sidebar) return;
    sidebar.textContent = "";

    const mkItem = (value, label, count) => {
      const item = document.createElement("cb-sidebar-item");
      item.setAttribute("value", value);
      if (value === selectedFeed) item.setAttribute("active", "");
      const name = document.createElement("span");
      name.className = "bc-feed-name";
      name.textContent = label;
      item.appendChild(name);
      if (count > 0) {
        const badge = document.createElement("span");
        badge.className = "bc-unread-count";
        badge.textContent = String(count);
        item.appendChild(badge);
      }
      return item;
    };

    // Top (no header): All Items + Public Feeds + My Feed
    const top = document.createElement("cb-sidebar-section");
    top.appendChild(mkItem("all", "All Items", unreadCountFor("all")));
    top.appendChild(mkItem("public", "Public Feeds", unreadCountFor("public")));
    top.appendChild(mkItem("mine", "My Feed", 0));
    sidebar.appendChild(top);

    // Subscriptions
    const subSec = document.createElement("cb-sidebar-section");
    subSec.setAttribute("header", "Subscriptions");
    if (subs.length === 0) {
      const empty = document.createElement("cb-sidebar-item");
      empty.setAttribute("disabled", "");
      empty.textContent = "No feeds yet";
      subSec.appendChild(empty);
    } else {
      for (const s of subs) {
        subSec.appendChild(mkItem(s.pubkey, nameForAuthor(s.pubkey), unreadCountFor(s.pubkey)));
      }
    }
    sidebar.appendChild(subSec);

    // Discover — auto-built directory of every feed seen on the network
    // that you don't already follow. Online feeds float to the top.
    const discoverable = discoveredFeeds().filter((f) => !subSet.has(f.pubkey));
    if (discoverable.length) {
      const disc = document.createElement("cb-sidebar-section");
      disc.setAttribute("header", "Discover");
      for (const f of discoverable) {
        const item = document.createElement("cb-sidebar-item");
        item.setAttribute("value", "discover:" + f.pubkey);
        const name = document.createElement("span");
        name.className = "bc-feed-name";
        name.textContent = nameForAuthor(f.pubkey);
        if (f.online) {
          const dot = document.createElement("span");
          dot.className = "bc-online-dot";
          dot.title = "online now";
          name.prepend(dot);
        }
        item.appendChild(name);
        const add = document.createElement("span");
        add.className = "px-icon px-plus bc-discover-add";
        item.appendChild(add);
        disc.appendChild(item);
      }
      sidebar.appendChild(disc);
    }
  }

  function renderList() {
    if (!root) return;
    const listEl = root.querySelector(".bc-list");
    if (!listEl) return;
    listEl.textContent = "";
    const events = eventsForFeed(selectedFeed);
    if (!events.length) {
      const empty = document.createElement("div");
      empty.className = "bc-list-empty";
      empty.textContent =
        selectedFeed === "mine"
          ? "You haven't posted yet. Use the compose button to publish."
          : selectedFeed === "public"
            ? "No public posts seen yet. They'll appear here as peers broadcast."
            : "No posts yet. Subscribe to a feed or wait for posts to arrive.";
      listEl.appendChild(empty);
      return;
    }
    for (const ev of events) {
      listEl.appendChild(renderRow(ev));
    }
  }

  function renderRow(ev) {
    const row = document.createElement("div");
    row.className = "bc-row";
    row.dataset.id = ev.id;
    if (ev.id === selectedPostId) row.classList.add("is-selected");
    if (!readIds.has(ev.id)) row.classList.add("is-unread");

    const dot = document.createElement("span");
    dot.className = "bc-row-dot";
    row.appendChild(dot);

    const main = document.createElement("div");
    main.className = "bc-row-main";
    const title = document.createElement("div");
    title.className = "bc-row-title";
    title.textContent = ev.title || "(untitled)";
    const meta = document.createElement("div");
    meta.className = "bc-row-meta";
    meta.textContent = `${nameForAuthor(ev.author)} · ${relTime(ev.ts)}`;
    main.appendChild(title);
    main.appendChild(meta);
    row.appendChild(main);

    row.addEventListener("click", () => openPost(ev.id));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openPostMenu(e.clientX, e.clientY, ev);
    });
    return row;
  }

  function openPostMenu(x, y, ev) {
    /** @type {any[]} */
    const items = [
      readIds.has(ev.id)
        ? { label: "Mark as unread", action: () => setRead(ev.id, false) }
        : { label: "Mark as read", action: () => setRead(ev.id, true) },
      { label: "Copy link to post", action: () => copyPostLink(ev) },
    ];
    if (ev.author === myPubkey()) {
      items.push({ separator: true });
      items.push({ label: "Delete post…", action: () => deletePost(ev) });
    }
    openContextMenu(x, y, items);
  }

  async function setRead(id, read) {
    if (read) {
      readIds.add(id);
      await storeMarkRead(id);
    } else {
      readIds.delete(id);
      await storeMarkUnread(id);
    }
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
  }

  async function copyPostLink(ev) {
    const link = toExternalLink(`beacon:post?k=${ev.author}&id=${ev.id}`);
    try {
      await navigator.clipboard.writeText(link);
      alertDialog("A link to this post has been copied to the clipboard.", { title: "Copy Link" });
    } catch {
      await promptDialog("Copy this link to share the post:", {
        title: "Copy Link",
        defaultValue: link,
      });
    }
  }

  async function deletePost(ev) {
    const ok = await confirmDialog(
      "Delete this post? It's removed from your device, but peers who already received it keep their copy.",
      { title: "Delete Post", okLabel: "Delete" },
    );
    if (!ok) return;
    await deleteMyEvent(ev.id);
    knownEvents.delete(ev.id);
    readIds.delete(ev.id);
    if (selectedPostId === ev.id) clearArticle();
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
  }

  async function openPost(id) {
    const ev = knownEvents.get(id);
    if (!ev) return;
    selectedPostId = id;
    if (!readIds.has(id)) {
      readIds.add(id);
      await storeMarkRead(id);
    }
    renderArticle(ev);
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
  }

  function renderArticle(ev) {
    if (!root) return;
    const article = root.querySelector(".bc-article");
    const empty = root.querySelector(".bc-reader cb-empty");
    const pane = root.querySelector(".bc-compose-pane");
    if (pane) pane.hidden = true;
    if (empty) empty.hidden = true;
    if (!article) return;
    article.hidden = false;
    article.querySelector(".bc-article-title").textContent = ev.title || "(untitled)";
    const metaEl = article.querySelector(".bc-article-meta");
    metaEl.textContent = `${nameForAuthor(ev.author)} · ${fullTime(ev.ts)}`;
    // Offer a one-click subscribe when reading an unfollowed author (e.g.
    // from the Public Feeds firehose).
    if (ev.author !== myPubkey() && !subSet.has(ev.author)) {
      const sub = document.createElement("button");
      sub.className = "bc-subscribe-btn";
      sub.textContent = "Subscribe";
      sub.addEventListener("click", async () => {
        const known = rosterRef.find((r) => r.pubkey === ev.author);
        await doSubscribe(ev.author, known?.screenName || "");
        backfilled.delete(ev.author);
        await maybeBackfill(rosterRef);
      });
      metaEl.appendChild(document.createTextNode(" "));
      metaEl.appendChild(sub);
    }
    const bodyEl = article.querySelector(".bc-article-body");
    bodyEl.textContent = "";
    // Render Markdown in a sandboxed iframe (no scripts) — post bodies come
    // from untrusted peers, so raw-HTML passthrough must not execute.
    const frame = document.createElement("iframe");
    frame.className = "bc-article-frame";
    frame.setAttribute("sandbox", "");
    frame.srcdoc = wrapMarkdownHtml(mdToHtml(ev.body || ""));
    bodyEl.appendChild(frame);
  }

  function clearArticle() {
    if (!root) return;
    selectedPostId = null;
    const article = root.querySelector(".bc-article");
    const empty = root.querySelector(".bc-reader cb-empty");
    const pane = root.querySelector(".bc-compose-pane");
    if (article) article.hidden = true;
    if (pane) pane.hidden = true;
    if (empty) empty.hidden = false;
  }

  function updateStatus() {
    if (!root) return;
    const status = root.querySelector(".bc-status");
    if (!status) return;
    const peers = rosterRef.length;
    const unread = totalUnread();
    const bits = [networkState.get()];
    bits.push(`${peers} feed${peers === 1 ? "" : "s"} online`);
    if (unread) bits.push(`${unread} unread`);
    status.textContent = bits.join(" · ");
  }

  // ---- network event handling ---------------------------------------
  function onEvent(event) {
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    // Surface only if it's relevant to a feed we'd show.
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
  }

  function onRoster(r) {
    rosterRef = r;
    renderSidebar();
    updateStatus();
    maybeBackfill(r);
  }

  function lastTsForAuthor(pubkey) {
    let max = 0;
    for (const e of knownEvents.values()) if (e.author === pubkey && e.ts > max) max = e.ts;
    return max;
  }

  async function maybeBackfill(roster) {
    for (const r of roster) {
      if (!subSet.has(r.pubkey)) continue;
      if (backfilled.has(r.pubkey)) continue;
      backfilled.add(r.pubkey);
      await netBackfillFrom(r.pubkey, lastTsForAuthor(r.pubkey));
    }
  }

  async function refreshAll() {
    // Re-backfill every subscribed feed currently online.
    let total = 0;
    for (const r of rosterRef) {
      if (!subSet.has(r.pubkey)) continue;
      total += await netBackfillFrom(r.pubkey, lastTsForAuthor(r.pubkey));
    }
    return total;
  }

  // ---- subscriptions ------------------------------------------------
  async function refreshSubs() {
    subs = await getSubs();
    subSet = new Set(subs.map((s) => s.pubkey));
    renderSidebar();
    renderList();
    updateStatus();
  }

  function parseFollowTarget(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    // Bare 64-hex pubkey.
    const hex = /^[0-9a-fA-F]{64}$/.exec(s);
    if (hex) return s.toLowerCase();
    // beacon:follow?k=<hex> (optionally wrapped as a web #link=).
    const m = /[?&]k=([0-9a-fA-F]{64})/.exec(s);
    if (m) return m[1].toLowerCase();
    return null;
  }

  async function promptFollow() {
    const raw = await promptDialog("Paste a feed's pubkey or a Beacon follow link:", {
      title: "Follow Feed",
      okLabel: "Follow",
    });
    if (raw == null) return;
    const pubkey = parseFollowTarget(raw);
    if (!pubkey) {
      alertDialog("That doesn't look like a feed pubkey or follow link.", { title: "Follow Feed" });
      return;
    }
    if (pubkey === myPubkey()) {
      alertDialog("That's your own feed.", { title: "Follow Feed" });
      return;
    }
    const known = rosterRef.find((r) => r.pubkey === pubkey);
    await doSubscribe(pubkey, known?.screenName || "");
    // refreshSubs runs via TOPIC_SUBS_CHANGED; backfill now if online.
    backfilled.delete(pubkey);
    await maybeBackfill(rosterRef);
  }

  // ---- compose (inline pane in the reading column) ------------------
  function openComposer() {
    if (!root) return;
    const article = root.querySelector(".bc-article");
    const empty = root.querySelector(".bc-reader cb-empty");
    const pane = root.querySelector(".bc-compose-pane");
    if (article) article.hidden = true;
    if (empty) empty.hidden = true;
    if (!pane) return;
    pane.hidden = false;
    const titleEl = pane.querySelector(".bc-compose-title");
    const bodyEl = pane.querySelector(".bc-compose-body");
    titleEl.value = "";
    bodyEl.value = "";
    pane.querySelector(".bc-compose-publish").disabled = true;
    setComposeTab(pane, "write");
    titleEl.focus();
  }

  function closeComposer() {
    if (!root) return;
    const pane = root.querySelector(".bc-compose-pane");
    if (pane) pane.hidden = true;
    // Restore whatever the reader was showing before.
    if (selectedPostId && knownEvents.has(selectedPostId)) {
      renderArticle(knownEvents.get(selectedPostId));
    } else {
      const empty = root.querySelector(".bc-reader cb-empty");
      if (empty) empty.hidden = false;
    }
  }

  function setComposeTab(pane, tab) {
    const strip = pane.querySelector(".bc-compose-tab-strip");
    if (strip) strip.value = tab;
    const bodyEl = pane.querySelector(".bc-compose-body");
    const preview = pane.querySelector(".bc-compose-preview");
    if (tab === "preview") {
      preview.srcdoc = wrapMarkdownHtml(mdToHtml(bodyEl.value || ""));
      bodyEl.hidden = true;
      preview.hidden = false;
    } else {
      preview.hidden = true;
      bodyEl.hidden = false;
      bodyEl.focus();
    }
  }

  function wireComposer(pane) {
    const titleEl = pane.querySelector(".bc-compose-title");
    const bodyEl = pane.querySelector(".bc-compose-body");
    const publishBtn = pane.querySelector(".bc-compose-publish");
    const sync = () => {
      publishBtn.disabled = titleEl.value.trim().length === 0;
    };
    titleEl.addEventListener("input", sync);
    bodyEl.addEventListener("input", sync);
    pane.querySelector(".bc-compose-tab-strip").addEventListener("tab-change", (e) => {
      setComposeTab(pane, e.detail.value);
    });
    pane.querySelector(".bc-compose-cancel").addEventListener("click", () => closeComposer());
    pane.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = titleEl.value.trim();
      if (!title) return;
      publishBtn.disabled = true;
      try {
        const ev = await netPost(title, bodyEl.value);
        pane.hidden = true;
        await openPost(ev.id); // show the freshly published post
      } catch (err) {
        console.error("[Beacon] publish failed", err);
        publishBtn.disabled = false;
      }
    });
  }

  // ---- share --------------------------------------------------------
  async function shareMyFeed() {
    const pk = myPubkey();
    if (!pk) return;
    const link = toExternalLink(`beacon:follow?k=${pk}`);
    try {
      await navigator.clipboard.writeText(link);
      alertDialog("A link to your feed has been copied to the clipboard.", { title: "Share Feed" });
    } catch {
      await promptDialog("Copy this link to share your feed:", {
        title: "Share Feed",
        defaultValue: link,
      });
    }
  }

  // ---- mark read ----------------------------------------------------
  async function markFeedRead(feed) {
    const ids = eventsForFeed(feed)
      .map((e) => e.id)
      .filter((id) => !readIds.has(id));
    if (!ids.length) return;
    for (const id of ids) readIds.add(id);
    await markManyRead(ids);
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
  }
  const markAllRead = () => markFeedRead(selectedFeed);

  // ---- tray ---------------------------------------------------------
  function ensureTray() {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Beacon",
      icon: "px-rss",
      onClick: () => instance.show(),
    });
  }
  function updateTrayBadge() {
    if (!tray.has(TRAY_ID)) return;
    const w = getSingletonWindow(APP_ID);
    const visible = !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    tray.update(TRAY_ID, { attention: totalUnread() > 0 && !visible });
  }

  // ---- wiring -------------------------------------------------------
  function wire(r) {
    r.querySelector(".bc-refresh").addEventListener("click", async () => {
      await refreshAll();
    });
    r.querySelector(".bc-compose").addEventListener("click", () => openComposer());
    wireComposer(r.querySelector(".bc-compose-pane"));
    r.querySelector(".bc-follow").addEventListener("click", () => promptFollow());
    r.querySelector(".bc-mark-read").addEventListener("click", () => markAllRead());
    r.querySelector(".bc-share").addEventListener("click", () => shareMyFeed());

    const sidebar = r.querySelector(".bc-sidebar");
    sidebar.addEventListener("sidebar-change", async (e) => {
      const value = e.detail.value;
      if (value.startsWith("discover:")) {
        // Clicking a discoverable feed subscribes to it.
        const pubkey = value.slice("discover:".length);
        const known = rosterRef.find((x) => x.pubkey === pubkey);
        await doSubscribe(pubkey, known?.screenName || "");
        backfilled.delete(pubkey);
        await maybeBackfill(rosterRef);
        // After subscribing, switch to that feed.
        selectedFeed = pubkey;
        clearArticle();
        return;
      }
      selectedFeed = value;
      clearArticle();
      renderList();
      renderSidebar();
    });

    // Right-click a feed to mark it read, and unsubscribe (subscriptions only).
    sidebar.addEventListener("contextmenu", (e) => {
      const item = /** @type {HTMLElement} */ (e.target).closest("cb-sidebar-item");
      if (!item) return;
      const value = item.getAttribute("value");
      if (!value || value.startsWith("discover:")) return; // discover items aren't feeds yet
      e.preventDefault();
      /** @type {any[]} */
      const items = [{ label: "Mark feed read", action: () => markFeedRead(value) }];
      if (subSet.has(value)) {
        items.push({ separator: true });
        items.push({
          label: "Unsubscribe",
          action: async () => {
            const ok = await confirmDialog(`Unsubscribe from “${nameForAuthor(value)}”?`, {
              title: "Unsubscribe",
            });
            if (!ok) return;
            await doUnsubscribe(value);
            if (selectedFeed === value) {
              selectedFeed = "all";
              clearArticle();
            }
          },
        });
      }
      openContextMenu(e.clientX, e.clientY, items);
    });
  }

  // ---- start --------------------------------------------------------
  async function startNetwork() {
    // Hydrate from cache first so the reader isn't empty pre-connect.
    readIds = await getReadIds();
    const cached = await getSeen({ limit: 500 });
    for (const ev of cached) knownEvents.set(ev.id, ev);
    await refreshSubs();
    renderList();
    renderSidebar();
    updateStatus();
    updateTrayBadge();
    if (netStarted) return;
    netStarted = true;
    await netStart({ onEvent, onRoster });
    updateStatus();
  }

  async function ensureWindow() {
    if (win) return win;
    const tpl = await loadTemplate("js/apps/beacon/template.html", "tpl-beacon");
    win = await mountWindow({
      app: APP_ID,
      title: "Beacon",
      singleton: true,
      width: 720,
      height: 520,
      styles: [styleSheet],
      setup(w, contentRoot) {
        root = contentRoot;
        root.appendChild(tpl);
        wire(root);
        const off = busOn(TOPIC_SUBS_CHANGED, () => refreshSubs());
        cleanups.push(off);
        netOff = networkState.on(() => updateStatus());
      },
    });
    return win;
  }

  const instance = {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      ensureTray();
      await startNetwork();
      updateTrayBadge();
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
      updateTrayBadge();
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    },
    async openUrl(url) {
      await this.show();
      // beacon:post?k=<hex>&id=<id> — open a specific post (deep link).
      const postId = /[?&]id=([0-9a-f]{64})/.exec(url || "")?.[1];
      const author = parseFollowTarget(url);
      if (postId) {
        if (knownEvents.has(postId)) {
          await openPost(postId);
        } else if (author && author !== myPubkey()) {
          // Don't have it cached — subscribe to the author so it backfills,
          // then open it once it arrives.
          await doSubscribe(author, "");
          backfilled.delete(author);
          await maybeBackfill(rosterRef);
          if (knownEvents.has(postId)) await openPost(postId);
          else selectedFeed = author;
          renderSidebar();
          renderList();
        }
        return;
      }
      // beacon:follow?k=<hex> — subscribe to a feed by pubkey.
      if (author && author !== myPubkey()) {
        const known = rosterRef.find((r) => r.pubkey === author);
        await doSubscribe(author, known?.screenName || "");
        backfilled.delete(author);
        await maybeBackfill(rosterRef);
        selectedFeed = author;
        renderSidebar();
        renderList();
      }
    },
    onQuit() {
      tray.remove(TRAY_ID);
      if (netOff) {
        netOff();
        netOff = null;
      }
      for (const fn of cleanups) {
        try {
          fn();
        } catch {}
      }
      cleanups.length = 0;
      netStop();
      netStarted = false;
      knownEvents.clear();
      backfilled.clear();
      subs = [];
      subSet = new Set();
      rosterRef = [];
      readIds = new Set();
      selectedFeed = "all";
      selectedPostId = null;
      win = null;
      root = null;
    },
  };
  return instance;
}
