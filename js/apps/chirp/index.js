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
  like as netLike,
  reply as netReply,
  repost as netRepost,
  resolveMention,
  getRoster,
  requestMedia as netRequestMedia,
  isRelayMode,
  setRelayMode,
  findRelay,
  backfillAuthorVia as netBackfillAuthorVia,
  publishProfile as netPublishProfile,
  search as netSearch,
} from "../../chirp/net.js";
import { prepareMedia, mediaKind, MediaTooLargeError, MAX_MEDIA_BYTES } from "../../chirp/media.js";
import { promptDialog, alertDialog, customDialog, confirmDialog } from "../../dialog.js";
import { openMenu } from "../../menu.js";
import { identiconSvg } from "../../identicon.js";
import { loadAppModule } from "../../app-registry.js";
import {
  likesFor,
  likedBy,
  repostsFor,
  repliesTo,
  topLevelPosts,
} from "../../chirp/interactions.js";
import { parseHashtags, matchesQuery } from "../../chirp/protocol.js";
import {
  getSeen,
  putMedia,
  hasMedia,
  getMedia,
  getLastReadTs,
  setLastReadTs,
  getRelayStats,
  getAllProfiles,
} from "../../chirp/store.js";
import { notificationsFor, unreadCount } from "../../chirp/notifications.js";
import {
  getFollows,
  isFollowing,
  follow as doFollow,
  unfollow as doUnfollow,
  TOPIC_FOLLOWS_CHANGED,
  getBlocks,
  isBlocked,
  block as doBlock,
  unblock as doUnblock,
  TOPIC_BLOCKS_CHANGED,
  getMutes,
  isMuted,
  mute as doMute,
  unmute as doUnmute,
  TOPIC_MUTES_CHANGED,
  getLists,
  createList,
  renameList,
  deleteList,
  addToList,
  removeFromList,
  TOPIC_LISTS_CHANGED,
} from "../../chirp/lists.js";
import { on as busOn } from "../../bus.js";
import { current, setScreenName } from "../../identity.js";
import { now } from "../../time.js";
import { networkState } from "../../network/index.js";
import * as tray from "../../taskbar/tray.js";

const APP_ID = "chirp";

// ---------------------------------------------------------------------------
// Linkify helper — token regex at module level (stateless, reusable).
// The actual linkifyInto function is defined inside create() so it can
// close over openProfile. See below.
// ---------------------------------------------------------------------------
const TOKEN_RE = /(^|[^\w])([@#])([A-Za-z0-9_]{1,32})/g;

// ---------------------------------------------------------------------------
// Mention-autocomplete popover — body-mounted floater. CSS adopted globally
// once at module load (the documented floater exception, like Buzz's popover).
// ---------------------------------------------------------------------------
const POPOVER_CSS = `
.chirp-mention-pop {
  position: absolute;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.25);
  z-index: 10001;
  min-width: 160px;
  max-width: 260px;
  box-shadow: 2px 2px 6px rgb(0 0 0 / 0.3);
  font-family: 'VT323', monospace;
  font-size: 14px;
}
.chirp-mention-pop-item {
  padding: 4px 8px;
  cursor: var(--cursor-pointer);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgb(var(--c-fg) / 1);
}
.chirp-mention-pop-item:hover,
.chirp-mention-pop-item.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-accent) / 1);
}
`;
const popoverSheet = new CSSStyleSheet();
popoverSheet.replaceSync(POPOVER_CSS);
document.adoptedStyleSheets = [...document.adoptedStyleSheets, popoverSheet];

export function create() {
  let win = null;
  let root = null;

  const knownEvents = new Map(); // id -> event (dedupe + re-filter for Following/Profile)
  const backfilled = new Set(); // pubkeys already backfilled this session
  const profiles = new Map(); // pubkey -> latest sanitized profile event (name/bio/links/avatar)
  const avatarUrlCache = new Map(); // avatar media hash -> object URL (deduped; revoked on quit)

  let followSet = new Set(); // pubkeys I follow
  let blockSet = new Set(); // pubkeys I block (cached for filtering)
  let muteSet = new Set(); // pubkeys I mute (hidden from feeds, still cached/served)
  let profilePubkey = null; // author currently shown in Profile tab
  let threadPostId = null; // id of the post whose thread is open, or null
  let threadReturnTab = "firehose"; // tab to return to when Back is clicked
  let hashtagReturnTab = "firehose"; // tab to return to when hashtag Back is clicked
  let listFeedId = null; // id of the list whose timeline is open, or null
  let listFeedMembers = new Set(); // member pubkeys of the open list (live prepend)
  let searchToken = 0; // bumped per search so a stale relay response can't append

  const cleanups = [];

  let pendingMedia = null; // { hash, mime, w?, h? } staged for the next post
  // Object URLs for rendered <video>/<audio> in posts. Unlike <img> (revoked
  // once decoded on load), media elements stream from the URL on demand
  // (seek/replay), so the URL must outlive `load` — revoked together on quit.
  const mediaUrls = new Set();
  let lastReadTs = 0; // notifications watermark (loaded on start)
  let unread = 0; // current unread notification count

  // -------------------------------------------------------------------
  // Mention-autocomplete state (one shared popover, body-mounted floater)
  // -------------------------------------------------------------------
  let popoverEl = null;
  let popoverItems = [];
  let popoverIndex = -1;
  let popoverTA = null; // textarea the popover is currently serving
  let replyAutoCleanup = null; // cleanup for the reply textarea's autocomplete attachment

  function destroyPopover() {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
    popoverItems = [];
    popoverIndex = -1;
    popoverTA = null;
  }

  function renderPopover(candidates, ta) {
    if (!candidates.length) {
      destroyPopover();
      return;
    }
    popoverTA = ta;
    if (!popoverEl) {
      popoverEl = document.createElement("div");
      popoverEl.className = "chirp-mention-pop";
      document.body.appendChild(popoverEl);
    }
    popoverEl.textContent = "";
    popoverItems = candidates;
    popoverIndex = -1;
    for (let i = 0; i < candidates.length; i++) {
      const item = document.createElement("div");
      item.className = "chirp-mention-pop-item";
      item.textContent = "@" + candidates[i];
      item.addEventListener("mousedown", (e) => {
        e.preventDefault(); // don't blur the textarea
        acceptCandidate(candidates[i]);
      });
      popoverEl.appendChild(item);
    }
    // Position below the textarea
    const rect = ta.getBoundingClientRect();
    popoverEl.style.left = rect.left + "px";
    popoverEl.style.top = rect.bottom + 4 + "px";
  }

  function highlightPopoverItem(idx) {
    const items = popoverEl ? popoverEl.querySelectorAll(".chirp-mention-pop-item") : [];
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle("is-selected", i === idx);
    }
  }

  function acceptCandidate(name) {
    if (!popoverTA) return;
    const ta = popoverTA;
    const before = ta.value.slice(0, ta.selectionStart);
    const after = ta.value.slice(ta.selectionStart);
    const replaced = before.replace(/@([A-Za-z0-9_]*)$/, "@" + name + " ");
    ta.value = replaced + after;
    // Put caret right after inserted text
    const pos = replaced.length;
    ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    destroyPopover();
    ta.focus();
  }

  function getPopoverCandidates(fragment) {
    const frag = fragment.toLowerCase();
    const seen = new Set();
    const names = [];
    // Live roster: online peers (getRoster from net.js)
    for (const r of getRoster()) {
      const sn = (r.screenName || "").trim();
      if (sn && sn.toLowerCase().startsWith(frag) && !seen.has(sn.toLowerCase())) {
        seen.add(sn.toLowerCase());
        names.push(sn);
      }
    }
    // Cached follows: people we follow even when offline (followsRef updated on TOPIC_FOLLOWS_CHANGED)
    for (const f of followsRef) {
      const sn = (f.screenName || "").trim();
      if (sn && sn.toLowerCase().startsWith(frag) && !seen.has(sn.toLowerCase())) {
        seen.add(sn.toLowerCase());
        names.push(sn);
      }
    }
    return names.slice(0, 6);
  }

  function attachAutocomplete(ta) {
    function onInput() {
      const before = ta.value.slice(0, ta.selectionStart);
      const m = /@([A-Za-z0-9_]*)$/.exec(before);
      if (m) {
        const candidates = getPopoverCandidates(m[1]);
        renderPopover(candidates, ta);
      } else {
        destroyPopover();
      }
    }

    function onKeydown(e) {
      if (!popoverEl) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        popoverIndex = Math.min(popoverIndex + 1, popoverItems.length - 1);
        highlightPopoverItem(popoverIndex);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        popoverIndex = Math.max(popoverIndex - 1, 0);
        highlightPopoverItem(popoverIndex);
      } else if (e.key === "Enter" && popoverIndex >= 0) {
        e.preventDefault();
        acceptCandidate(popoverItems[popoverIndex]);
      } else if (e.key === "Escape") {
        destroyPopover();
      }
    }

    function onBlur() {
      // Small delay so mousedown on a popover item fires first
      setTimeout(() => {
        if (popoverTA === ta) destroyPopover();
      }, 150);
    }

    ta.addEventListener("input", onInput);
    ta.addEventListener("keydown", onKeydown);
    ta.addEventListener("blur", onBlur);

    return () => {
      ta.removeEventListener("input", onInput);
      ta.removeEventListener("keydown", onKeydown);
      ta.removeEventListener("blur", onBlur);
      if (popoverTA === ta) destroyPopover();
    };
  }

  // -------------------------------------------------------------------
  // Linkify — converts text into DOM nodes with styled mention/hashtag spans.
  // Defined inside create() to close over openProfile (defined further below).
  // NEVER uses innerHTML with user content.
  // -------------------------------------------------------------------
  /** @param {HTMLElement} container @param {string} str */
  function linkifyInto(container, str) {
    if (!str) return;
    TOKEN_RE.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = TOKEN_RE.exec(str)) !== null) {
      const pre = m[1]; // prefix char (non-word) or ""
      const sigil = m[2]; // @ or #
      const word = m[3];
      const matchStart = m.index + pre.length; // index of the sigil
      if (matchStart > last) {
        container.appendChild(document.createTextNode(str.slice(last, matchStart)));
      }
      const span = document.createElement("span");
      if (sigil === "@") {
        const pk = resolveMention(word) || "";
        span.className = "chirp-link chirp-mention";
        span.dataset.pk = pk;
        span.textContent = "@" + word;
        if (pk) {
          span.style.cursor = "var(--cursor-pointer)";
          span.addEventListener("click", () => openProfile(pk, word));
        }
      } else {
        const tag = word.toLowerCase();
        span.className = "chirp-link chirp-hashtag";
        span.dataset.tag = tag;
        span.textContent = "#" + word;
        span.addEventListener("click", () => openHashtag(tag));
      }
      container.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last < str.length) {
      container.appendChild(document.createTextNode(str.slice(last)));
    }
  }

  let rosterRef = [];
  let followsRef = []; // cached follow list for autocomplete (populated by refreshFollows)
  function getRosterRef() {
    return rosterRef;
  }

  function lastTsForAuthor(pubkey) {
    let max = 0;
    for (const e of knownEvents.values()) if (e.author === pubkey && e.ts > max) max = e.ts;
    return max;
  }

  async function maybeBackfill(roster) {
    const online = new Set(roster.map((r) => r.pubkey));
    // Followed authors who ARE online: backfill straight from them.
    for (const r of roster) {
      if (!followSet.has(r.pubkey)) continue;
      if (backfilled.has(r.pubkey)) continue;
      backfilled.add(r.pubkey);
      await netBackfillFrom(r.pubkey, lastTsForAuthor(r.pubkey));
    }
    // Followed authors who are OFFLINE: ask a reachable relay for their posts
    // (the Phase 4 offline-catch-up path). Only fires when a serving relay is
    // present in the roster.
    const relay = findRelay(current()?.signingPubkey);
    if (!relay) return;
    for (const pk of followSet) {
      if (online.has(pk)) continue;
      if (backfilled.has(pk)) continue;
      backfilled.add(pk);
      await netBackfillAuthorVia(relay.pubkey, pk, lastTsForAuthor(pk));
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
    // Live roster (reflects screen-name changes immediately) wins; fall back to
    // the author's cached profile event name so a name resolves while offline.
    const r = getRosterRef().find((x) => x.pubkey === pubkey);
    if (r && r.screenName) return r.screenName;
    const p = profiles.get(pubkey);
    return p && p.name ? p.name : "";
  }

  // An <img> avatar for an author: deterministic identicon by default (instant,
  // offline), upgraded to their uploaded avatar if their profile carries one.
  function makeAvatar(pubkey, size) {
    const img = document.createElement("img");
    img.className = "chirp-avatar";
    img.dataset.pubkey = pubkey;
    img.width = size;
    img.height = size;
    img.alt = "";
    identiconSvg(pubkey, size).then((svg) => {
      if (!img.dataset.custom) img.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    });
    const prof = profiles.get(pubkey);
    if (prof && prof.avatar && prof.avatar.hash) loadCustomAvatar(img, pubkey, prof.avatar);
    return img;
  }

  async function loadCustomAvatar(img, pubkey, ref) {
    let url = avatarUrlCache.get(ref.hash);
    if (!url) {
      let rec = (await hasMedia(ref.hash)) ? await getMedia(ref.hash) : null;
      if (!rec) rec = await netRequestMedia(pubkey, ref.hash);
      if (!rec || !rec.blob) return;
      url = avatarUrlCache.get(ref.hash); // a concurrent caller may have won the race
      if (!url) {
        url = URL.createObjectURL(rec.blob);
        avatarUrlCache.set(ref.hash, url);
      }
    }
    if (!img.isConnected) return;
    img.dataset.custom = "1";
    img.src = url;
  }

  // Re-skin every avatar in the DOM for `pubkey` once a fresher profile (with a
  // new uploaded avatar) arrives — cheap, runs only on profile updates.
  function refreshAvatarsFor(pubkey) {
    if (!root) return;
    const prof = profiles.get(pubkey);
    if (!prof || !prof.avatar || !prof.avatar.hash) return;
    for (const img of root.querySelectorAll(`img.chirp-avatar[data-pubkey="${pubkey}"]`)) {
      if (img.dataset.custom) continue;
      loadCustomAvatar(img, pubkey, prof.avatar);
    }
  }

  function renderQuoteCard(targetEvent) {
    const card = document.createElement("div");
    card.className = "chirp-quote";
    if (!targetEvent) {
      card.textContent = "post unavailable";
      card.style.opacity = "0.5";
      return card;
    }
    const authorName = nameForAuthor(targetEvent.author) || shortPubkey(targetEvent.author);
    const qHead = document.createElement("div");
    qHead.className = "chirp-post-head";
    const qAvatar = makeAvatar(targetEvent.author, 24);
    const qName = document.createElement("span");
    qName.className = "chirp-post-name";
    qName.textContent = authorName;
    const qHandle = document.createElement("span");
    qHandle.className = "chirp-post-handle";
    qHandle.textContent = "@" + shortPubkey(targetEvent.author);
    const qTime = document.createElement("span");
    qTime.className = "chirp-post-time";
    qTime.textContent = relTime(targetEvent.ts);
    qHead.append(qAvatar, qName, qHandle, qTime);
    const qText = document.createElement("div");
    qText.className = "chirp-post-text";
    linkifyInto(qText, targetEvent.text || "");
    card.append(qHead, qText);
    return card;
  }

  function renderPost(event, name) {
    const el = document.createElement("div");
    el.className = "chirp-post";
    el.dataset.id = event.id;
    el.dataset.author = event.author;
    const displayName = name || nameForAuthor(event.author) || shortPubkey(event.author);

    if (event.kind === "repost") {
      // Repost card: header line + optional comment + nested quote
      const repostHead = document.createElement("div");
      repostHead.className = "chirp-repost-head";
      const repostGlyph = document.createElement("span");
      repostGlyph.className = "px-icon px-repeat";
      const repostLabel = document.createElement("span");
      repostLabel.textContent = " " + displayName + " reposted";
      repostHead.append(repostGlyph, repostLabel);
      el.append(repostHead);

      if (event.comment) {
        const commentEl = document.createElement("div");
        commentEl.className = "chirp-post-text";
        commentEl.textContent = event.comment;
        el.append(commentEl);
      }

      const targetEvent = knownEvents.get(event.target);
      el.append(renderQuoteCard(targetEvent));
    } else {
      const head = document.createElement("div");
      head.className = "chirp-post-head";
      const avatar = makeAvatar(event.author, 36);
      avatar.classList.add("chirp-avatar-post");
      avatar.style.cursor = "var(--cursor-pointer)";
      avatar.addEventListener("click", () => openProfile(event.author, displayName));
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
      head.append(avatar, nameEl, handle, time);
      const text = document.createElement("div");
      text.className = "chirp-post-text";
      linkifyInto(text, event.text || "");
      el.append(head, text);
      if (event.media) attachMedia(el, event);
    }

    // For a repost card the action row engages the original post, not the repost event.
    // If the original isn't cached yet (quote shows "post unavailable"), omit the row.
    const actionTarget = event.kind === "repost" ? knownEvents.get(event.target) : event;
    if (!actionTarget) return el;

    const actions = document.createElement("div");
    actions.className = "chirp-actions";
    actions.dataset.countFor = actionTarget.id;
    const me = current();
    const all = () => [...knownEvents.values()];

    const replyBtn = actionButton("px-message", "reply");
    replyBtn.querySelector(".chirp-action-count").textContent = String(
      repliesTo(all(), actionTarget.id).length,
    );
    replyBtn.addEventListener("click", () => openThread(actionTarget));

    const repostBtn = actionButton("px-repeat", "repost");
    repostBtn.querySelector(".chirp-action-count").textContent = String(
      repostsFor(all(), actionTarget.id).length,
    );
    repostBtn.addEventListener("click", () => openRepost(actionTarget));

    const likeBtn = actionButton("px-heart", "like");
    const likers = likesFor(all(), actionTarget.id);
    likeBtn.querySelector(".chirp-action-count").textContent = String(likers.length);
    if (me && likedBy(all(), actionTarget.id, me.signingPubkey)) likeBtn.classList.add("is-active");
    likeBtn.addEventListener("click", async () => {
      if (me && likedBy([...knownEvents.values()], actionTarget.id, me.signingPubkey)) return; // one like
      likeBtn.classList.add("is-active");
      await netLike(actionTarget.id, actionTarget.author);
    });

    actions.append(replyBtn, repostBtn, likeBtn);
    el.append(actions);
    return el;
  }

  function prependToFeed(feedName, event) {
    if (!root) return;
    const feed = root.querySelector(`.chirp-feed[data-feed="${feedName}"]`);
    if (!feed) return;
    feed.prepend(renderPost(event, nameForAuthor(event.author)));
  }

  function onEvent(event) {
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    if (blockSet.has(event.author)) {
      updateStatus();
      return; // cached but not surfaced
    }
    // Muted authors are cached (and relayed) but kept out of the aggregated
    // feeds — only their own Profile still surfaces them live.
    const muted = muteSet.has(event.author);
    if (event.kind === "post" && !event.replyTo) {
      if (!muted) prependToFeed("firehose", event);
      if (!muted && followSet.has(event.author)) {
        const feed = root && root.querySelector('.chirp-feed[data-feed="following"]');
        if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
        const empty = root && root.querySelector("cb-empty[data-overlay]");
        if (empty) empty.hidden = true;
      }
      if (profilePubkey === event.author) {
        const feed = root && root.querySelector('.chirp-feed[data-feed="profile"]');
        if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
      }
      if (!muted && listFeedId && listFeedMembers.has(event.author)) {
        const feed = root && root.querySelector('.chirp-feed[data-feed="listfeed"]');
        if (feed) {
          feed.prepend(renderPost(event, nameForAuthor(event.author)));
          const empty = root.querySelector('.chirp-view[data-view="listfeed"] cb-empty');
          if (empty) empty.hidden = true;
        }
      }
    } else if (event.kind === "like") {
      refreshCounts(event.target);
    } else if (event.kind === "repost") {
      refreshCounts(event.target);
      if (!muted) prependToFeed("firehose", event);
      if (!muted && followSet.has(event.author)) {
        const feed = root && root.querySelector('.chirp-feed[data-feed="following"]');
        if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
      }
      if (profilePubkey === event.author) {
        const feed = root && root.querySelector('.chirp-feed[data-feed="profile"]');
        if (feed) feed.prepend(renderPost(event, nameForAuthor(event.author)));
      }
    } else if (event.kind === "post" && event.replyTo) {
      refreshCounts(event.replyTo); // bump the parent's reply count
      appendReplyIfThreadOpen(event); // Task 5 defines; safe no-op stub until then
    }
    // Any inbound event may change my notifications/unread.
    if (root && root.querySelector('.chirp-view[data-view="notifications"]')?.hidden === false) {
      renderNotifications();
      markNotificationsRead();
    }
    recomputeUnread();
    updateStatus();
  }

  // A peer's (or my own) profile metadata arrived. Latest-wins: keep it only if
  // newer, then re-skin live UI — the open profile header and any feed avatars.
  function onProfile(event) {
    if (!event || typeof event.author !== "string") return;
    const existing = profiles.get(event.author);
    if (existing && typeof existing.ts === "number" && existing.ts >= event.ts) return;
    profiles.set(event.author, event);
    if (profilePubkey === event.author) renderProfileHeader(event.author);
    refreshAvatarsFor(event.author);
  }

  function updateStatus() {
    if (!root) return;
    const status = root.querySelector(".chirp-status");
    if (!status) return;
    const base = networkState.get();
    status.textContent = isRelayMode() ? `${base} · relaying` : base;
  }

  async function renderRelay() {
    if (!root) return;
    const check = root.querySelector(".chirp-relay-check");
    if (check) check.checked = isRelayMode();
    const stats = await getRelayStats();
    const set = (sel, n) => {
      const el = root.querySelector(sel);
      if (el) el.textContent = String(n);
    };
    set(".chirp-relay-events", stats.events);
    set(".chirp-relay-authors", stats.authors);
    set(".chirp-relay-media", stats.media);
  }

  async function refreshFollows() {
    const list = await getFollows();
    followSet = new Set(list.map((f) => f.pubkey));
    followsRef = list; // cache for autocomplete
    rebuildFollowing();
    if (profilePubkey) await renderProfileHeader(profilePubkey);
  }

  async function refreshBlocks() {
    blockSet = new Set((await getBlocks()).map((b) => b.pubkey));
    // Re-render every view so blocked authors disappear immediately.
    rebuildFirehose();
    rebuildFollowing();
    if (profilePubkey) await openProfile(profilePubkey, "");
    renderNotifications();
    recomputeUnread();
  }

  async function refreshMutes() {
    muteSet = new Set((await getMutes()).map((m) => m.pubkey));
    // Muted authors vanish from aggregated feeds (not from their own profile).
    rebuildFirehose();
    rebuildFollowing();
    renderNotifications();
    recomputeUnread();
    if (profilePubkey) await renderProfileHeader(profilePubkey);
  }

  // A list changed (created/renamed/deleted, or members added/removed). Refresh
  // whichever lists view is showing; re-render the open profile so the "Add to
  // List" membership ticks stay current.
  async function refreshLists() {
    if (!root) return;
    const listsViewOpen = root.querySelector('.chirp-view[data-view="lists"]')?.hidden === false;
    if (listsViewOpen) renderListsOverview();
    const feedViewOpen = root.querySelector('.chirp-view[data-view="listfeed"]')?.hidden === false;
    if (feedViewOpen && listFeedId) {
      const list = (await getLists()).find((l) => l.id === listFeedId);
      if (!list) {
        // The open list was deleted elsewhere — fall back to the overview.
        listFeedId = null;
        const tabs = root.querySelector("cb-tabs.chirp-tabs");
        if (tabs) tabs.value = "lists";
        for (const v of root.querySelectorAll(".chirp-view")) {
          v.hidden = v.getAttribute("data-view") !== "lists";
        }
        renderListsOverview();
        return;
      }
      listFeedMembers = new Set(list.members.map((m) => m.pubkey));
      const title = root.querySelector(".chirp-listfeed-title");
      if (title) title.textContent = list.name;
      renderListMembers(list);
      renderListFeed();
    }
  }

  // Hidden from the AGGREGATED feeds (Firehose/Following/Notifications/
  // hashtag): blocked OR muted. A muted author's own Profile still shows.
  function feedHidden(pubkey) {
    return blockSet.has(pubkey) || muteSet.has(pubkey);
  }

  function rebuildFirehose() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="firehose"]');
    if (!feed) return;
    feed.textContent = "";
    const items = [...knownEvents.values()]
      .filter((e) => !feedHidden(e.author))
      .filter((e) => (e.kind === "post" && !e.replyTo) || e.kind === "repost")
      .sort((a, b) => b.ts - a.ts);
    for (const ev of items) feed.append(renderPost(ev, nameForAuthor(ev.author)));
  }

  function rebuildFollowing() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="following"]');
    const empty = root.querySelector("cb-empty[data-overlay]");
    if (!feed) return;
    feed.textContent = "";
    const seen = [...knownEvents.values()]
      .filter((e) => e.kind === "post" && !e.replyTo && followSet.has(e.author))
      .filter((e) => !feedHidden(e.author))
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
      .filter((e) => e.kind === "post" && !e.replyTo && e.author === pubkey)
      .filter((e) => !blockSet.has(e.author))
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
    const prof = profiles.get(pubkey);
    const name = screenName || nameForAuthor(pubkey) || shortPubkey(pubkey);

    // Identity row: large avatar + name/handle column.
    const top = document.createElement("div");
    top.className = "chirp-profile-top";
    const avatar = makeAvatar(pubkey, 64);
    avatar.classList.add("chirp-avatar-large");
    const idCol = document.createElement("div");
    idCol.className = "chirp-profile-id";
    const h = document.createElement("div");
    h.className = "chirp-profile-name";
    h.textContent = name;
    const handle = document.createElement("div");
    handle.className = "chirp-profile-handle";
    handle.textContent = "@" + shortPubkey(pubkey);
    idCol.append(h, handle);
    top.append(avatar, idCol);
    box.append(top);

    if (prof && prof.bio) {
      const bio = document.createElement("div");
      bio.className = "chirp-profile-bio";
      bio.textContent = prof.bio;
      box.append(bio);
    }
    if (prof && Array.isArray(prof.links) && prof.links.length) {
      const links = document.createElement("div");
      links.className = "chirp-profile-links";
      for (const url of prof.links) {
        const a = document.createElement("button");
        a.className = "chirp-profile-link";
        const ic = document.createElement("span");
        ic.className = "px-icon px-link";
        const label = document.createElement("span");
        label.textContent = url.replace(/^https?:\/\//i, "");
        a.append(ic, label);
        a.addEventListener("click", () => openExternal(url));
        links.append(a);
      }
      box.append(links);
    }

    const actions = document.createElement("div");
    actions.className = "chirp-profile-actions";
    if (isMe) {
      const editBtn = document.createElement("button");
      editBtn.className = "chirp-edit-profile-btn";
      editBtn.textContent = "Edit Profile";
      editBtn.addEventListener("click", () => openEditProfile());
      actions.append(editBtn);
    } else {
      const btn = document.createElement("button");
      const following = await isFollowing(pubkey);
      btn.className = "chirp-follow-btn";
      btn.textContent = following ? "Unfollow" : "Follow";
      btn.addEventListener("click", async () => {
        if (await isFollowing(pubkey)) await doUnfollow(pubkey);
        else await doFollow(pubkey, name);
      });
      const muteBtn = document.createElement("button");
      const muted = await isMuted(pubkey);
      muteBtn.className = "chirp-mute-btn";
      muteBtn.textContent = muted ? "Unmute" : "Mute";
      muteBtn.addEventListener("click", async () => {
        if (await isMuted(pubkey)) await doUnmute(pubkey);
        else await doMute(pubkey, name);
      });
      const blockBtn = document.createElement("button");
      const blocked = await isBlocked(pubkey);
      blockBtn.className = "chirp-block-btn";
      blockBtn.textContent = blocked ? "Unblock" : "Block";
      blockBtn.addEventListener("click", async () => {
        if (await isBlocked(pubkey)) await doUnblock(pubkey);
        else await doBlock(pubkey, name);
      });
      const listBtn = document.createElement("button");
      listBtn.className = "chirp-addlist-btn";
      listBtn.textContent = "Add to List";
      listBtn.addEventListener("click", () => {
        const r = listBtn.getBoundingClientRect();
        openAddToListMenu(r.left, r.bottom, pubkey, name);
      });
      actions.append(btn, muteBtn, blockBtn, listBtn);
    }
    box.append(actions);
  }

  // Open an external profile link in the Surf browser app (cross-app handoff
  // via the registry — never an import). http(s) only; sanitizeProfile already
  // guaranteed the scheme, so this is belt-and-suspenders.
  async function openExternal(url) {
    if (!/^https?:\/\//i.test(url)) return;
    const surf = await loadAppModule("surf");
    if (surf && surf.openUrl) await surf.openUrl(url);
    else if (surf && surf.show) await surf.show();
  }

  function labeledField(labelText, control) {
    const wrap = document.createElement("label");
    wrap.className = "chirp-edit-field";
    const span = document.createElement("span");
    span.className = "chirp-edit-label";
    span.textContent = labelText;
    wrap.append(span, control);
    return wrap;
  }

  // Self-service profile editor: name, bio, links, and avatar upload. Saving
  // updates the cross-app screen name (what posts/mentions already key off) and
  // publishes a signed profile event carrying the richer fields.
  async function openEditProfile() {
    const me = current();
    if (!me) return;
    const myPk = me.signingPubkey;
    const prof = profiles.get(myPk);

    const form = document.createElement("div");
    form.className = "chirp-edit-form";

    // Avatar row: live preview + change/reset, file input feeds prepareMedia.
    const preview = makeAvatar(myPk, 64);
    preview.classList.add("chirp-avatar-large");
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.hidden = true;
    const changeBtn = document.createElement("button");
    changeBtn.type = "button";
    changeBtn.className = "chirp-edit-avatar-btn";
    changeBtn.textContent = "Change…";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "chirp-edit-avatar-btn";
    clearBtn.textContent = "Use identicon";
    const avControls = document.createElement("div");
    avControls.className = "chirp-edit-avatar-controls";
    avControls.append(changeBtn, clearBtn, fileInput);
    const avatarRow = document.createElement("div");
    avatarRow.className = "chirp-edit-avatar-row";
    avatarRow.append(preview, avControls);

    // undefined = unchanged, null = reset to identicon, object = new ref.
    let stagedAvatar;
    let stagedUrl = null;
    const showIdenticon = () => {
      delete preview.dataset.custom;
      identiconSvg(myPk, 64).then((svg) => {
        if (!preview.dataset.custom)
          preview.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
      });
    };
    changeBtn.addEventListener("click", () => fileInput.click());
    clearBtn.addEventListener("click", () => {
      stagedAvatar = null;
      if (stagedUrl) {
        URL.revokeObjectURL(stagedUrl);
        stagedUrl = null;
      }
      showIdenticon();
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const media = await prepareMedia(file);
        await putMedia(media.hash, { blob: media.blob, mime: media.mime, w: media.w, h: media.h });
        stagedAvatar = { hash: media.hash, mime: media.mime, w: media.w, h: media.h };
        if (stagedUrl) URL.revokeObjectURL(stagedUrl);
        stagedUrl = URL.createObjectURL(media.blob);
        preview.dataset.custom = "1";
        preview.src = stagedUrl;
      } catch (err) {
        if (err instanceof MediaTooLargeError) {
          await alertDialog(
            `That image is too large. The limit is ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB.`,
          );
        } else {
          await alertDialog("That file isn't a supported image.");
        }
      }
    });

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 40;
    nameInput.value = me.screenName || "";
    nameInput.placeholder = "Display name";
    const bioInput = document.createElement("textarea");
    bioInput.maxLength = 200;
    bioInput.rows = 3;
    bioInput.value = (prof && prof.bio) || "";
    bioInput.placeholder = "A short bio";
    const linksInput = document.createElement("textarea");
    linksInput.rows = 3;
    linksInput.value = (prof && prof.links ? prof.links : []).join("\n");
    linksInput.placeholder = "https://example.com\n(one link per line)";

    form.append(
      labeledField("Avatar", avatarRow),
      labeledField("Name", nameInput),
      labeledField("Bio", bioInput),
      labeledField("Links", linksInput),
    );

    const ok = await customDialog({
      title: "Edit Profile",
      body: form,
      okLabel: "Save",
      cancelLabel: "Cancel",
      parent: win,
      styles: [styleSheet],
    });
    if (stagedUrl) URL.revokeObjectURL(stagedUrl);
    if (!ok) return;

    const newName = nameInput.value.trim();
    if (newName && newName !== (me.screenName || "")) await setScreenName(newName);

    const links = linksInput.value
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const fields = { name: newName || me.screenName || "", bio: bioInput.value, links };
    if (stagedAvatar === undefined) {
      if (prof && prof.avatar) fields.avatar = prof.avatar; // keep existing
    } else if (stagedAvatar) {
      fields.avatar = stagedAvatar;
    }
    await netPublishProfile(fields);
    // My own name change should show in already-rendered feeds immediately.
    rebuildFirehose();
    rebuildFollowing();
  }

  function actionButton(glyph, kind) {
    const b = document.createElement("button");
    b.className = `chirp-action chirp-action-${kind}`;
    const ic = document.createElement("span");
    ic.className = `px-icon ${glyph}`;
    const ct = document.createElement("span");
    ct.className = "chirp-action-count";
    b.append(ic, ct);
    return b;
  }

  async function openThread(event) {
    if (!root) return;
    threadPostId = event.id;
    const tabs = root.querySelector("cb-tabs.chirp-tabs");
    threadReturnTab = (tabs && tabs.value) || "firehose";
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "thread";
    }
    const parent = root.querySelector(".chirp-thread-parent");
    parent.textContent = "";
    parent.append(renderPost(event, nameForAuthor(event.author)));
    const feed = root.querySelector('.chirp-feed[data-feed="thread"]');
    feed.textContent = "";
    for (const r of repliesTo([...knownEvents.values()], event.id)) {
      feed.append(renderPost(r, nameForAuthor(r.author)));
    }
    wireReplyComposer(event);
  }

  function openHashtag(tag) {
    if (!root) return;
    const tabs = root.querySelector("cb-tabs.chirp-tabs");
    hashtagReturnTab = (tabs && tabs.value) || "firehose";
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "hashtag";
    }
    const title = root.querySelector(".chirp-hashtag-title");
    if (title) title.textContent = "#" + tag;
    const feed = root.querySelector('.chirp-feed[data-feed="hashtag"]');
    if (!feed) return;
    feed.textContent = "";
    const posts = topLevelPosts([...knownEvents.values()])
      .filter((e) => !feedHidden(e.author))
      .filter((e) =>
        parseHashtags(e.text || "")
          .map((t) => t.toLowerCase())
          .includes(tag),
      );
    for (const ev of posts) feed.append(renderPost(ev, nameForAuthor(ev.author)));
    const empty = root.querySelector('.chirp-view[data-view="hashtag"] cb-empty');
    if (empty) {
      empty.textContent = `No cached posts with #${tag} yet.`;
      empty.hidden = posts.length > 0;
    }
  }

  // ---- Search: local seen-cache + global relay fan-out --------------------

  async function doSearch(query) {
    if (!root) return;
    const q = String(query || "").trim();
    const feed = root.querySelector('.chirp-feed[data-feed="search"]');
    const status = root.querySelector(".chirp-search-status");
    const empty = root.querySelector('.chirp-view[data-view="search"] cb-empty');
    if (!feed) return;
    const token = ++searchToken;
    feed.textContent = "";
    if (empty) empty.hidden = true;
    if (!q) {
      if (status) status.hidden = true;
      return;
    }
    const shown = new Set();
    // Local results from the in-memory seen-cache render instantly.
    const local = [...knownEvents.values()]
      .filter((e) => matchesQuery(e, q))
      .filter((e) => !feedHidden(e.author))
      .sort((a, b) => b.ts - a.ts);
    for (const ev of local) {
      shown.add(ev.id);
      feed.append(renderPost(ev, nameForAuthor(ev.author)));
    }
    if (empty) empty.hidden = local.length > 0;
    // Then fan out to serving relays for cross-author discovery.
    if (status) {
      status.hidden = false;
      status.textContent = "Searching the network…";
    }
    await netSearch(q, {
      onResult: (ev) => {
        if (token !== searchToken) return; // a newer search superseded this one
        if (shown.has(ev.id) || feedHidden(ev.author)) return;
        shown.add(ev.id);
        feed.append(renderPost(ev, nameForAuthor(ev.author)));
        if (empty) empty.hidden = true;
      },
    });
    if (token !== searchToken) return;
    if (status) {
      status.hidden = false;
      status.textContent = shown.size
        ? `${shown.size} ${shown.size === 1 ? "result" : "results"}`
        : "No matching posts found.";
    }
    if (empty) empty.hidden = shown.size > 0;
  }

  // ---- Lists: curated author lists + filtered timelines -------------------

  async function renderListsOverview() {
    if (!root) return;
    const box = root.querySelector(".chirp-lists");
    if (!box) return;
    box.textContent = "";
    const lists = await getLists();
    const empty = root.querySelector('.chirp-view[data-view="lists"] cb-empty');
    if (empty) empty.hidden = lists.length > 0;
    for (const list of lists) {
      const row = document.createElement("div");
      row.className = "chirp-list-row";
      const name = document.createElement("span");
      name.className = "chirp-list-row-name";
      name.textContent = list.name;
      const count = document.createElement("span");
      count.className = "chirp-list-row-count";
      const n = list.members.length;
      count.textContent = `${n} ${n === 1 ? "member" : "members"}`;
      row.append(name, count);
      row.addEventListener("click", () => openListFeed(list.id));
      box.append(row);
    }
  }

  async function openListFeed(id) {
    if (!root) return;
    const list = (await getLists()).find((l) => l.id === id);
    if (!list) return;
    listFeedId = id;
    listFeedMembers = new Set(list.members.map((m) => m.pubkey));
    const tabs = root.querySelector("cb-tabs.chirp-tabs");
    if (tabs) tabs.value = "lists"; // Back returns to the Lists overview
    for (const v of root.querySelectorAll(".chirp-view")) {
      v.hidden = v.getAttribute("data-view") !== "listfeed";
    }
    const title = root.querySelector(".chirp-listfeed-title");
    if (title) title.textContent = list.name;
    renderListMembers(list);
    renderListFeed();
  }

  function renderListMembers(list) {
    if (!root) return;
    const box = root.querySelector(".chirp-listfeed-members");
    if (!box) return;
    box.textContent = "";
    if (!list.members.length) {
      const hint = document.createElement("span");
      hint.className = "chirp-listfeed-hint";
      hint.textContent = "No members yet — add people from their profile.";
      box.append(hint);
      return;
    }
    for (const m of list.members) {
      const chip = document.createElement("span");
      chip.className = "chirp-member-chip";
      const av = makeAvatar(m.pubkey, 20);
      const label = document.createElement("span");
      label.textContent = nameForAuthor(m.pubkey) || m.screenName || shortPubkey(m.pubkey);
      const rm = document.createElement("button");
      rm.className = "chirp-member-remove";
      rm.dataset.tooltip = "Remove from list";
      rm.innerHTML = '<span class="px-icon px-close"></span>';
      rm.addEventListener("click", async (e) => {
        e.stopPropagation();
        await removeFromList(list.id, m.pubkey);
      });
      const open = document.createElement("span");
      open.className = "chirp-member-open";
      open.append(av, label);
      open.addEventListener("click", () => openProfile(m.pubkey, m.screenName || ""));
      chip.append(open, rm);
      box.append(chip);
    }
  }

  function renderListFeed() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="listfeed"]');
    if (!feed) return;
    feed.textContent = "";
    const posts = topLevelPosts([...knownEvents.values()])
      .filter((e) => listFeedMembers.has(e.author))
      .filter((e) => !feedHidden(e.author));
    for (const ev of posts) feed.append(renderPost(ev, nameForAuthor(ev.author)));
    const empty = root.querySelector('.chirp-view[data-view="listfeed"] cb-empty');
    if (empty) empty.hidden = posts.length > 0;
  }

  function openListMenu(x, y) {
    if (!listFeedId) return;
    const id = listFeedId;
    openMenu({
      x,
      y,
      items: [
        {
          label: "Rename list…",
          icon: "px-edit",
          action: async () => {
            const list = (await getLists()).find((l) => l.id === id);
            const name = await promptDialog("Rename list:", {
              title: "Rename List",
              defaultValue: list ? list.name : "",
            });
            if (name != null && name.trim()) await renameList(id, name);
          },
        },
        {
          label: "Delete list",
          icon: "px-trash",
          action: async () => {
            const list = (await getLists()).find((l) => l.id === id);
            const ok = await confirmDialog(
              `Delete the list "${list ? list.name : ""}"? Its members aren't unfollowed — only the list is removed.`,
              { title: "Delete List", okLabel: "Delete" },
            );
            if (!ok) return;
            await deleteList(id);
            // Return to the Lists overview.
            listFeedId = null;
            const tabs = root && root.querySelector("cb-tabs.chirp-tabs");
            if (tabs) tabs.value = "lists";
            for (const v of root.querySelectorAll(".chirp-view")) {
              v.hidden = v.getAttribute("data-view") !== "lists";
            }
            renderListsOverview();
          },
        },
      ],
    });
  }

  // "Add to List" menu for a profile: each list as a toggle (checked when the
  // author is already a member), plus an inline New List… that creates and adds.
  async function openAddToListMenu(x, y, pubkey, name) {
    const lists = await getLists();
    /** @type {any[]} */
    const items = lists.map((l) => ({
      label: l.name,
      indicator: "check",
      current: l.members.some((m) => m.pubkey === pubkey),
      keepOpen: true,
      action: async () => {
        const fresh = (await getLists()).find((x2) => x2.id === l.id);
        if (fresh && fresh.members.some((m) => m.pubkey === pubkey))
          await removeFromList(l.id, pubkey);
        else await addToList(l.id, pubkey, name);
      },
    }));
    if (items.length) items.push({ separator: true });
    items.push({
      label: "New List…",
      icon: "px-plus",
      action: async () => {
        const listName = await promptDialog("Name the new list:", { title: "New List" });
        if (listName == null || !listName.trim()) return;
        const rec = await createList(listName);
        await addToList(rec.id, pubkey, name);
      },
    });
    openMenu({ x, y, items });
  }

  async function openRepost(event) {
    const comment = await promptDialog("Add a comment (optional) and repost:", {
      title: "Repost",
      okLabel: "Repost",
      defaultValue: "",
    });
    if (comment === null) return; // cancelled
    await netRepost(event.id, event.author, comment.trim());
  }

  function refreshCounts(postId) {
    if (!root || !postId) return;
    const all = [...knownEvents.values()];
    // Select action rows by data-count-for — covers both the original post's own card
    // AND any repost card whose action row engages this post (Fix 2).
    for (const actions of root.querySelectorAll(
      `.chirp-actions[data-count-for="${cssEscape(postId)}"]`,
    )) {
      const r = actions.querySelector(".chirp-action-reply .chirp-action-count");
      const rp = actions.querySelector(".chirp-action-repost .chirp-action-count");
      const lk = actions.querySelector(".chirp-action-like .chirp-action-count");
      if (r) r.textContent = String(repliesTo(all, postId).length);
      if (rp) rp.textContent = String(repostsFor(all, postId).length);
      if (lk) lk.textContent = String(likesFor(all, postId).length);
    }
  }

  function appendReplyIfThreadOpen(event) {
    if (!root || threadPostId !== event.replyTo) return;
    const feed = root.querySelector('.chirp-feed[data-feed="thread"]');
    if (feed) feed.append(renderPost(event, nameForAuthor(event.author)));
  }

  function wireReplyComposer(parentEvent) {
    const ta = root.querySelector(".chirp-reply-text");
    const btn = root.querySelector(".chirp-reply-btn");
    ta.value = "";
    btn.disabled = true;
    ta.oninput = () => (btn.disabled = ta.value.trim().length === 0);
    // The reply textarea is static (created once in setup). Re-attaching on every
    // openThread() would stack listeners, so replace the prior attachment first.
    if (replyAutoCleanup) replyAutoCleanup();
    replyAutoCleanup = attachAutocomplete(ta);
    btn.onclick = async () => {
      const text = ta.value.trim();
      if (!text) return;
      btn.disabled = true;
      try {
        await netReply(text, parentEvent.id, parentEvent.author);
        ta.value = "";
      } catch (e) {
        console.error("[Chirp] reply failed", e);
        btn.disabled = false;
      }
    };
  }

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&");
  }

  // The composer preview element for a staged attachment, by mime kind.
  function buildPreviewEl(mime, url) {
    const kind = mediaKind(mime);
    if (kind === "video") {
      const v = document.createElement("video");
      v.className = "chirp-media-thumb";
      v.muted = true;
      v.preload = "metadata";
      v.playsInline = true;
      v.src = url;
      return v;
    }
    if (kind === "audio") {
      const a = document.createElement("audio");
      a.className = "chirp-media-thumb";
      a.controls = true;
      a.preload = "metadata";
      a.src = url;
      return a;
    }
    const img = document.createElement("img");
    img.className = "chirp-media-thumb";
    img.alt = "attachment preview";
    img.src = url;
    return img;
  }

  // Append the right element for a post's media ref (image/video/audio,
  // discriminated by mime), fetching bytes on demand.
  async function attachMedia(container, event) {
    if (!event.media || !event.media.hash) return;
    const kind = mediaKind(event.media.mime) || "image";
    let el;
    if (kind === "video") {
      el = document.createElement("video");
      el.controls = true;
      el.preload = "metadata";
      el.playsInline = true;
    } else if (kind === "audio") {
      el = document.createElement("audio");
      el.controls = true;
      el.preload = "metadata";
    } else {
      el = document.createElement("img");
      el.alt = "attached image";
    }
    el.className = "chirp-post-media";
    container.appendChild(el);
    let rec = (await hasMedia(event.media.hash)) ? await getMedia(event.media.hash) : null;
    if (!rec) rec = await netRequestMedia(event.author, event.media.hash);
    if (!rec || !rec.blob) {
      el.remove();
      return;
    }
    const url = URL.createObjectURL(rec.blob);
    if (kind === "image") {
      // An <img> decodes once; the URL can be reclaimed as soon as it loads.
      el.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
      el.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
    } else {
      mediaUrls.add(url); // <video>/<audio> need the URL alive; revoked on quit
    }
    el.src = url;
  }

  const NOTIF_GLYPH = {
    reply: "px-message",
    like: "px-heart",
    repost: "px-repeat",
    mention: "px-at-sign",
  };
  const NOTIF_VERB = {
    reply: "replied to you",
    like: "liked your post",
    repost: "reposted you",
    mention: "mentioned you",
  };

  function myNotifications() {
    const me = current();
    if (!me) return [];
    return notificationsFor(
      [...knownEvents.values()],
      me.signingPubkey,
      me.screenName || "",
    ).filter((n) => !feedHidden(n.event.author));
  }

  function renderNotif(n) {
    const row = document.createElement("div");
    row.className = "chirp-notif";
    if (n.event.ts > lastReadTs) row.classList.add("is-unread");
    const g = document.createElement("div");
    g.className = "chirp-notif-glyph";
    const gi = document.createElement("span");
    gi.className = "px-icon " + (NOTIF_GLYPH[n.kind] || "px-message");
    g.appendChild(gi);
    const body = document.createElement("div");
    body.className = "chirp-notif-body";
    const line = document.createElement("div");
    line.className = "chirp-notif-line";
    const actor = document.createElement("span");
    actor.className = "chirp-notif-actor";
    actor.textContent = nameForAuthor(n.event.author) || shortPubkey(n.event.author);
    const verb = document.createElement("span");
    verb.textContent = " " + (NOTIF_VERB[n.kind] || "");
    const time = document.createElement("span");
    time.className = "chirp-notif-time";
    time.textContent = relTime(n.event.ts);
    line.append(actor, verb, time);
    body.append(line);
    if (n.event.text) {
      const snip = document.createElement("div");
      snip.className = "chirp-notif-snippet";
      snip.textContent =
        n.event.text.length > 140 ? n.event.text.slice(0, 140) + "…" : n.event.text;
      body.append(snip);
    }
    row.append(g, body);
    // Click → open the thread of the targeted post (or the mention itself).
    row.addEventListener("click", () => {
      const target = knownEvents.get(n.targetId) || n.event;
      openThread(target);
    });
    return row;
  }

  function renderNotifications() {
    if (!root) return;
    const feed = root.querySelector('.chirp-feed[data-feed="notifications"]');
    if (!feed) return;
    const notifs = myNotifications();
    feed.textContent = "";
    for (const n of notifs) feed.append(renderNotif(n));
    const empty = root.querySelector('.chirp-view[data-view="notifications"] cb-empty');
    if (empty) empty.hidden = notifs.length > 0;
  }

  // Recompute unread and update the tray badge (Task 6 supplies setTrayAttention).
  function recomputeUnread() {
    unread = unreadCount(myNotifications(), lastReadTs);
    setTrayAttention(unread > 0);
  }

  function markNotificationsRead() {
    lastReadTs = now().getTime();
    setLastReadTs(lastReadTs);
    unread = 0;
    setTrayAttention(false);
    // Drop the unread highlight on currently-rendered rows.
    if (root) {
      for (const r of root.querySelectorAll(".chirp-notif.is-unread"))
        r.classList.remove("is-unread");
    }
  }

  const TRAY_ID = "chirp";

  function ensureTray() {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Chirp",
      icon: "px-twitter",
      onClick: () => openFromTray(),
    });
  }

  function setTrayAttention(on) {
    if (!tray.has(TRAY_ID)) return;
    // Only badge while the window isn't the active foreground view — if the
    // user is looking at Chirp, there's nothing to alert.
    const w = getSingletonWindow(APP_ID);
    const visible = !!(w && !w.dataset.closed && !w.classList.contains("minimized"));
    tray.update(TRAY_ID, { attention: on && !visible });
  }

  async function openFromTray() {
    await instance.show();
    const tabs = root && root.querySelector("cb-tabs.chirp-tabs");
    if (tabs) tabs.value = "notifications";
    if (root) {
      for (const v of root.querySelectorAll(".chirp-view")) {
        v.hidden = v.getAttribute("data-view") !== "notifications";
      }
    }
    renderNotifications();
    markNotificationsRead();
  }

  function wireComposer(r) {
    const ta = r.querySelector(".chirp-compose-text");
    const btn = r.querySelector(".chirp-post-btn");
    const count = r.querySelector(".chirp-charcount");
    const attachBtn = r.querySelector(".chirp-attach-btn");
    const attachInput = r.querySelector(".chirp-attach-input");
    const preview = r.querySelector(".chirp-media-preview");
    const thumbWrap = r.querySelector(".chirp-media-thumb-wrap");
    const removeBtn = r.querySelector(".chirp-media-remove");
    let previewUrl = null; // object URL backing the current composer preview

    function syncPostEnabled() {
      btn.disabled = ta.value.trim().length === 0 && !pendingMedia;
    }
    function clearAttachment() {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = null;
      }
      pendingMedia = null;
      thumbWrap.textContent = "";
      preview.hidden = true;
      attachInput.value = "";
      syncPostEnabled();
    }

    ta.addEventListener("input", () => {
      count.textContent = String(280 - ta.value.length);
      syncPostEnabled();
    });
    cleanups.push(attachAutocomplete(ta));

    attachBtn.addEventListener("click", () => attachInput.click());
    attachInput.addEventListener("change", async () => {
      const file = attachInput.files && attachInput.files[0];
      if (!file) return;
      try {
        const prepared = await prepareMedia(file);
        await putMedia(prepared.hash, {
          blob: prepared.blob,
          mime: prepared.mime,
          w: prepared.w,
          h: prepared.h,
        });
        pendingMedia = { hash: prepared.hash, mime: prepared.mime, w: prepared.w, h: prepared.h };
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(prepared.blob);
        thumbWrap.textContent = "";
        thumbWrap.appendChild(buildPreviewEl(prepared.mime, previewUrl));
        preview.hidden = false;
        syncPostEnabled();
      } catch (e) {
        if (e instanceof MediaTooLargeError) {
          await alertDialog(
            `That file is too large to attach. The limit is ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB.`,
            { title: "Attachment too large" },
          );
        } else {
          console.error("[Chirp] media attach failed", e);
          await alertDialog("Sorry, that file couldn't be attached.", { title: "Attach failed" });
        }
      } finally {
        attachInput.value = ""; // allow re-picking the same file after an error
      }
    });
    removeBtn.addEventListener("click", clearAttachment);

    btn.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text && !pendingMedia) return;
      btn.disabled = true;
      try {
        await netPost(text, pendingMedia || undefined);
        ta.value = "";
        count.textContent = "280";
        clearAttachment();
      } catch (e) {
        console.error("[Chirp] post failed", e);
        syncPostEnabled();
      }
    });
  }

  let netStarted = false;
  async function startNetwork() {
    // hydrate profiles first so avatars/names resolve as the feed renders
    for (const p of await getAllProfiles()) profiles.set(p.author, p);
    // hydrate from cache first so the feed isn't empty pre-connect
    const cached = await getSeen({ limit: 200 });
    for (const ev of cached.slice().reverse()) onEvent(ev);
    await refreshFollows();
    await refreshBlocks();
    await refreshMutes();
    lastReadTs = await getLastReadTs();
    recomputeUnread();
    if (netStarted) return;
    netStarted = true;
    await netStart({
      onEvent,
      onProfile,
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
        root.querySelector(".chirp-thread-back").addEventListener("click", () => {
          threadPostId = null;
          const tabs = root.querySelector("cb-tabs.chirp-tabs");
          if (tabs) tabs.value = threadReturnTab;
          for (const v of root.querySelectorAll(".chirp-view")) {
            v.hidden = v.getAttribute("data-view") !== threadReturnTab;
          }
        });
        root.querySelector(".chirp-hashtag-back").addEventListener("click", () => {
          const tabs = root.querySelector("cb-tabs.chirp-tabs");
          if (tabs) tabs.value = hashtagReturnTab;
          for (const v of root.querySelectorAll(".chirp-view")) {
            v.hidden = v.getAttribute("data-view") !== hashtagReturnTab;
          }
        });
        root.querySelector(".chirp-new-list-btn").addEventListener("click", async () => {
          const name = await promptDialog("Name the new list:", { title: "New List" });
          if (name == null || !name.trim()) return;
          await createList(name);
        });
        root.querySelector(".chirp-listfeed-back").addEventListener("click", () => {
          listFeedId = null;
          const tabs = root.querySelector("cb-tabs.chirp-tabs");
          if (tabs) tabs.value = "lists";
          for (const v of root.querySelectorAll(".chirp-view")) {
            v.hidden = v.getAttribute("data-view") !== "lists";
          }
          renderListsOverview();
        });
        root.querySelector(".chirp-listfeed-menu").addEventListener("click", (e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openListMenu(r.left, r.bottom);
        });
        const searchInput = root.querySelector(".chirp-search-input");
        const searchBtn = root.querySelector(".chirp-search-btn");
        const runSearch = () => doSearch(searchInput.value);
        searchBtn.addEventListener("click", runSearch);
        searchInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            runSearch();
          }
        });
        const off = busOn(TOPIC_FOLLOWS_CHANGED, () => refreshFollows());
        cleanups.push(off);
        const offBlocks = busOn(TOPIC_BLOCKS_CHANGED, () => refreshBlocks());
        cleanups.push(offBlocks);
        const offMutes = busOn(TOPIC_MUTES_CHANGED, () => refreshMutes());
        cleanups.push(offMutes);
        const offLists = busOn(TOPIC_LISTS_CHANGED, () => refreshLists());
        cleanups.push(offLists);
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
      if (value === "notifications") {
        renderNotifications();
        markNotificationsRead();
      }
      if (value === "profile") {
        const me = current();
        if (me) openProfile(me.signingPubkey, me.screenName || "");
      }
      if (value === "lists") {
        listFeedId = null; // leaving any open list timeline
        renderListsOverview();
      }
      if (value === "search") {
        const input = r.querySelector(".chirp-search-input");
        if (input) input.focus();
      }
      if (value === "relay") renderRelay();
    });
    const check = r.querySelector(".chirp-relay-check");
    if (check) {
      check.addEventListener("change", async () => {
        await setRelayMode(check.checked, () => renderRelay());
        updateStatus();
        renderRelay();
      });
    }
  }

  const instance = {
    async show() {
      const w = await ensureWindow();
      showWindowGroup(w);
      ensureTray();
      await startNetwork();
    },
    hide() {
      const w = getSingletonWindow(APP_ID);
      if (w) hideWindowGroup(w);
      // Re-evaluate the badge: if unread accumulated while Chirp was foreground,
      // badge now that the window is no longer visible.
      setTrayAttention(unread > 0);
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
      tray.remove(TRAY_ID);
      if (replyAutoCleanup) {
        replyAutoCleanup();
        replyAutoCleanup = null;
      }
      destroyPopover();
      for (const fn of cleanups) {
        try {
          fn();
        } catch {}
      }
      cleanups.length = 0;
      netStop();
      netStarted = false;
      for (const u of mediaUrls) URL.revokeObjectURL(u);
      mediaUrls.clear();
      for (const u of avatarUrlCache.values()) URL.revokeObjectURL(u);
      avatarUrlCache.clear();
      profiles.clear();
      pendingMedia = null;
      lastReadTs = 0;
      unread = 0;
      knownEvents.clear();
      backfilled.clear();
      followSet = new Set();
      blockSet = new Set();
      muteSet = new Set();
      followsRef = [];
      rosterRef = [];
      profilePubkey = null;
      threadPostId = null;
      threadReturnTab = "firehose";
      hashtagReturnTab = "firehose";
      listFeedId = null;
      listFeedMembers = new Set();
      win = null;
      root = null;
    },
  };
  return instance;
}
