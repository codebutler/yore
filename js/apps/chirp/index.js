// js/apps/chirp/index.js
// Chirp — P2P microblog. Factory app: one singleton window with three
// tabs (Firehose, Following, Profile). Wires tab routing, composer,
// live Firehose feed from net events, and cache hydration on open.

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
} from "../../chirp/net.js";
import { getSeen } from "../../chirp/store.js";
import {
  getFollows,
  isFollowing,
  follow as doFollow,
  unfollow as doUnfollow,
  TOPIC_FOLLOWS_CHANGED,
} from "../../chirp/lists.js";
import { on as busOn } from "../../bus.js";
import { current } from "../../identity.js";
import { now } from "../../time.js";
import { networkState } from "../../network/index.js";

const APP_ID = "chirp";

export function create() {
  let win = null;
  let root = null;

  const knownEvents = new Map(); // id -> event (dedupe + re-filter for Following/Profile)
  const backfilled = new Set(); // pubkeys already backfilled this session

  let followSet = new Set(); // pubkeys I follow
  let profilePubkey = null; // author currently shown in Profile tab

  const cleanups = [];

  let rosterRef = [];
  function getRosterRef() {
    return rosterRef;
  }

  function lastTsForAuthor(pubkey) {
    let max = 0;
    for (const e of knownEvents.values()) if (e.author === pubkey && e.ts > max) max = e.ts;
    return max;
  }

  async function maybeBackfill(roster) {
    for (const r of roster) {
      if (!followSet.has(r.pubkey)) continue;
      if (backfilled.has(r.pubkey)) continue;
      backfilled.add(r.pubkey);
      await netBackfillFrom(r.pubkey, lastTsForAuthor(r.pubkey));
    }
  }

  function shortPubkey(pk) {
    return pk ? pk.slice(0, 8) : "????????";
  }

  function relTime(ts) {
    const secs = Math.max(0, Math.round((now().getTime() - ts) / 1000));
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
    return `${Math.floor(secs / 86400)}d`;
  }

  function nameForAuthor(pubkey) {
    // Own name: screen name from identity (not in roster)
    const me = current();
    if (me && me.signingPubkey === pubkey) {
      return me.screenName || shortPubkey(pubkey);
    }
    const r = getRosterRef().find((x) => x.pubkey === pubkey);
    return r ? r.screenName : "";
  }

  function renderPost(event, name) {
    const el = document.createElement("div");
    el.className = "chirp-post";
    el.dataset.id = event.id;
    el.dataset.author = event.author;
    const displayName = name || nameForAuthor(event.author) || shortPubkey(event.author);
    const head = document.createElement("div");
    head.className = "chirp-post-head";
    const nameEl = document.createElement("span");
    nameEl.className = "chirp-post-name";
    nameEl.textContent = displayName;
    nameEl.style.cursor = "var(--cursor-pointer)";
    nameEl.addEventListener("click", () => openProfile(event.author, displayName));
    const handle = document.createElement("span");
    handle.className = "chirp-post-handle";
    handle.textContent = "@" + shortPubkey(event.author);
    const time = document.createElement("span");
    time.className = "chirp-post-time";
    time.textContent = relTime(event.ts);
    head.append(nameEl, handle, time);
    const text = document.createElement("div");
    text.className = "chirp-post-text";
    text.textContent = event.text || "";
    el.append(head, text);
    return el;
  }

  function prependToFeed(feedName, event) {
    if (!root) return;
    const feed = root.querySelector(`.chirp-feed[data-feed="${feedName}"]`);
    if (!feed) return;
    feed.prepend(renderPost(event, nameForAuthor(event.author)));
  }

  function onEvent(event) {
    if (event.kind !== "post") return; // Phase 1: posts only
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    prependToFeed("firehose", event);
    if (followSet.has(event.author)) {
      const feed = root && root.querySelector('.chirp-feed[data-feed="following"]');
      if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
      const empty = root && root.querySelector("cb-empty[data-overlay]");
      if (empty) empty.hidden = true;
    }
    if (profilePubkey === event.author) {
      const feed = root && root.querySelector('.chirp-feed[data-feed="profile"]');
      if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
    }
    updateStatus();
  }

  function updateStatus() {
    if (!root) return;
    const status = root.querySelector(".chirp-status");
    if (status) status.textContent = networkState.get();
  }

  async function refreshFollows() {
    const list = await getFollows();
    followSet = new Set(list.map((f) => f.pubkey));
    rebuildFollowing();
    if (profilePubkey) await renderProfileHeader(profilePubkey);
  }

  function rebuildFollowing() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="following"]');
    const empty = root.querySelector("cb-empty[data-overlay]");
    if (!feed) return;
    feed.textContent = "";
    const seen = [...knownEvents.values()]
      .filter((e) => e.kind === "post" && followSet.has(e.author))
      .sort((a, b) => b.ts - a.ts);
    for (const ev of seen) feed.append(renderPost(ev, nameForAuthor(ev.author)));
    if (empty) empty.hidden = seen.length > 0;
  }

  async function openProfile(pubkey, screenName) {
    if (!root) return;
    profilePubkey = pubkey;
    // switch the tab UI to profile
    const tabs = root.querySelector("cb-tabs.chirp-tabs");
    if (tabs) tabs.value = "profile";
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "profile";
    }
    await renderProfileHeader(pubkey, screenName);
    const feed = root.querySelector('.chirp-feed[data-feed="profile"]');
    if (!feed) return;
    feed.textContent = "";
    const name = screenName || nameForAuthor(pubkey);
    const posts = [...knownEvents.values()]
      .filter((e) => e.kind === "post" && e.author === pubkey)
      .sort((a, b) => b.ts - a.ts);
    for (const ev of posts) feed.append(renderPost(ev, name));
  }

  async function renderProfileHeader(pubkey, screenName) {
    if (!root) return;
    const box = root.querySelector(".chirp-profile");
    if (!box) return;
    box.textContent = "";
    const me = current();
    const isMe = me && me.signingPubkey === pubkey;
    const name = screenName || nameForAuthor(pubkey) || shortPubkey(pubkey);
    const h = document.createElement("div");
    h.className = "chirp-profile-name";
    h.textContent = name;
    const handle = document.createElement("div");
    handle.className = "chirp-profile-handle";
    handle.textContent = "@" + shortPubkey(pubkey);
    box.append(h, handle);
    if (!isMe) {
      const btn = document.createElement("button");
      const following = await isFollowing(pubkey);
      btn.className = "chirp-follow-btn";
      btn.textContent = following ? "Unfollow" : "Follow";
      btn.addEventListener("click", async () => {
        if (await isFollowing(pubkey)) await doUnfollow(pubkey);
        else await doFollow(pubkey, name);
      });
      box.append(btn);
    }
  }

  function wireComposer(r) {
    const ta = r.querySelector(".chirp-compose-text");
    const btn = r.querySelector(".chirp-post-btn");
    const count = r.querySelector(".chirp-charcount");
    ta.addEventListener("input", () => {
      const left = 280 - ta.value.length;
      count.textContent = String(left);
      btn.disabled = ta.value.trim().length === 0;
    });
    btn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) return;
      btn.disabled = true;
      try {
        await netPost(text);
        ta.value = "";
        count.textContent = "280";
      } catch (e) {
        console.error("[Chirp] post failed", e);
        btn.disabled = ta.value.trim().length === 0;
      }
    });
  }

  let netStarted = false;
  async function startNetwork() {
    // hydrate from cache first so the feed isn't empty pre-connect
    const cached = await getSeen({ limit: 200 });
    for (const ev of cached.slice().reverse()) onEvent(ev);
    await refreshFollows();
    if (netStarted) return;
    netStarted = true;
    await netStart({
      onEvent,
      onRoster: (r) => {
        rosterRef = r;
        maybeBackfill(r);
      },
    });
    updateStatus();
  }

  async function ensureWindow() {
    if (win) return win;
    const tpl = await loadTemplate("js/apps/chirp/template.html", "tpl-chirp");
    win = await mountWindow({
      app: APP_ID,
      title: "Chirp",
      singleton: true,
      width: 460,
      height: 600,
      styles: [styleSheet],
      setup(w, contentRoot) {
        root = contentRoot;
        root.appendChild(tpl);
        wireTabs(root);
        wireComposer(root);
        const off = busOn(TOPIC_FOLLOWS_CHANGED, () => refreshFollows());
        cleanups.push(off);
      },
    });
    return win;
  }

  function wireTabs(r) {
    const tabs = r.querySelector(".chirp-tabs");
    tabs.addEventListener("tab-change", (e) => {
      const value = e.detail.value;
      for (const v of r.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== value;
      }
      // Selecting the Profile tab shows YOUR own profile (name-clicks open
      // other people's via openProfile). Without this the tab is blank
      // until a name is clicked.
      if (value === "profile") {
        const me = current();
        if (me) openProfile(me.signingPubkey, me.screenName || "");
      }
    });
  }

  return {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      await startNetwork();
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
    },
    isVisible() {
      const w = getSingletonWindow(APP_ID);
      return !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    },
    async openUrl(url) {
      // chirp:user?pk=<hex> — open a profile by pubkey
      const m = /[?&]pk=([0-9a-fA-F]{64})/.exec(url || "");
      await this.show();
      if (m) await openProfile(m[1], "");
    },
    onQuit() {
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
      followSet = new Set();
      profilePubkey = null;
      win = null;
      root = null;
    },
  };
}
