import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Beacon view (sdk/gui toolkit, DOM-free) — a feed reader with two backends.
// P2P feeds: a "feed" is a peer's pubkey; subscribing means following that
// pubkey, posts are signed events broadcast to online followers and
// backfilled to offline ones on reconnect. RSS feeds: a "feed" is a URL
// polled over plain fetch (the dev blog ships as the built-in
// "Development Blog" Atom subscription at blog/feed.xml). Three-pane reader:
// a Feeds dock panel, then the headline list and reading pane in a
// SplitView. You can also publish
// to your own (P2P) feed.
//
// The sidebar drives the OS yore-sidebar-* window through the toolkit's Sidebar
// component (richer per-item content — unread pills, online dots, discover
// add-glyphs — via its Widget-label/trailing/onContext spec); post bodies
// render in sandboxed iframes because they come from untrusted peers.
//
// The feed filtering/counting/discovery/backfill data model lives in
// apps/beacon/service/feed-store.ts (issue #438 W3 "views are UI-only" cleanup) — this
// file keeps only the mutable `knownEvents`/`backfilled` state (tightly
// wired to the network callbacks + dataTick bump) and thin wrappers that
// hand that state to the pure feed-store functions.

import {
  Menu,
  Box,
  Button,
  WebView,
  MarkdownView,
  markdownDocument,
  EmptyState,
  Input,
  TextArea,
  StatusBar,
  Badge,
  Command,
  ToolbarItem,
  Sidebar,
  SplitView,
  type SidebarGroup,
  type SidebarItemContext,
  type SidebarItemSpec,
  Widget,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  em,
  percent,
  transparentColor as transparent,
  Text,
  ListView,
  type ListViewRow,
  Segmented,
  SearchField,
  Spacer,
  Throbber,
  Progress,
  DockLayout,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  inputColor,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, untrack } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  start as netStart,
  stop as netStop,
  post as netPost,
  backfillFrom as netBackfillFrom,
} from "./service/net.ts";
import {
  getSubs,
  subscribe as doSubscribe,
  unsubscribe as doUnsubscribe,
  TOPIC_SUBS_CHANGED,
  type Subscription,
} from "./service/subs.ts";
import {
  getSeen,
  getReadIds,
  getMeta,
  setMeta,
  putManySeen,
  markRead as storeMarkRead,
  markUnread as storeMarkUnread,
  markManyRead,
  deleteMyEvent,
} from "./service/store.ts";
import {
  parseFollowTarget as parseFollowTargetPure,
  eventsForFeed as eventsForFeedPure,
  discoveredFeeds as discoveredFeedsPure,
  unreadCountFor as unreadCountForPure,
  totalUnread as totalUnreadPure,
  maybeBackfill as maybeBackfillPure,
  refreshAll as refreshAllPure,
  searchEvents,
  isPeerFeedId,
} from "./service/feed-store.ts";
import { fetchRssFeed, looksLikeFeedUrl, absolutizeItemHtml } from "./service/rss.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  wrapMarkdownHtml,
  mdToHtml,
  markdownContainsHtml,
  ARTICLE_CSS,
} from "../../sdk/lib/markdown.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { currentIdentity as current } from "../../sdk/system/identity.ts";
import { now } from "../../sdk/std/time.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { toExternalLink } from "../../sdk/system/urls.ts";
import * as tray from "../../sdk/system/tray.ts";

const TRAY_ID = "beacon";

/** The feeds rail docked left of the headline list, at the old rail's width. */
const BEACON_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["feeds"]), dockCenter()], [180, 1]),
);

// Post bodies render in a sandboxed iframe — they arrive from untrusted peers
// and arbitrary feeds, so raw-HTML passthrough must never execute. `sandbox`
// omits `allow-scripts`, which is what enforces that.
//
// `allow-same-origin` is required, and costs nothing here: a bare `sandbox=""`
// gives the frame an OPAQUE origin, and under the desktop's COEP
// `require-corp` every same-origin subresource then counts as cross-origin and
// is blocked (`ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep`)
// — which killed post images AND the frame's own sdk/platform/renderer/dom/styles/fonts.css + sdk/platform/renderer/dom/styles/tokens.css
// links, so articles lost their theme too. Without `allow-scripts` the document
// still can't run anything, so a same origin grants it no reach: nested frames
// inherit the sandbox flags and cannot re-enable scripting.
const ARTICLE_SANDBOX = { sameOrigin: true };

/** The same rendering choice serves received articles and the author preview. */
function articleBody(body: string, format: string | undefined, baseUrl?: string): Widget {
  // Authored HTML (including HTML embedded in Markdown) keeps the sandboxed
  // reader. Markdown without HTML is a shared widget document.
  const needsHtml = format === "html" || markdownContainsHtml(body);
  const html = needsHtml ? (format === "html" ? body : mdToHtml(body)) : "";
  const resolvedHtml = baseUrl
    ? absolutizeItemHtml(html, (relative) => new URL(relative, baseUrl).href)
    : html;
  return needsHtml
    ? new WebView()
        .sandbox(ARTICLE_SANDBOX)
        .document(wrapMarkdownHtml(resolvedHtml, ARTICLE_CSS))
        .grow()
        .wFull()
        .noBorder()
        .background(bgWindow())
    : new Box()
        .grow()
        .minH(0)
        .scrollY()
        .child(new MarkdownView(markdownDocument(body, baseUrl)));
}

import type { BeaconEvent } from "./service/feed-store.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { itemAt } from "../../sdk/std/array.ts";

type ClipboardWriter = { writeText(text: string): Promise<void> };

function clipboardWriter(value: unknown): value is ClipboardWriter {
  return (
    typeof value === "object" &&
    value !== null &&
    "writeText" in value &&
    typeof value.writeText === "function"
  );
}

function availableClipboardWriter(): ClipboardWriter | undefined {
  const navigatorValue: unknown = Reflect.get(globalThis, "navigator");
  if (typeof navigatorValue !== "object" || navigatorValue === null) return undefined;
  if (!("clipboard" in navigatorValue)) return undefined;
  const clipboard = navigatorValue.clipboard;
  return clipboardWriter(clipboard) ? clipboard : undefined;
}

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn" | "error"> & {
  warn(...args: unknown[]): unknown;
  error(...args: unknown[]): unknown;
};
interface RosterPeer {
  pubkey: string;
  screenName?: string;
}

export interface BeaconView {
  openUrl(url: string): Promise<void>;
  refreshTray(): void;
  dispose(): void;
}

// Re-exported for API compatibility — the implementation moved to
// apps/beacon/service/feed-store.ts.
export function parseFollowTarget(raw: string | null | undefined): string | null {
  return parseFollowTargetPure(raw ?? "");
}

function beaconView(
  cx: ViewCx,
  hooks: { requestShow(): unknown },
): {
  root: Window;
  openUrl(this: void, url: string): Promise<void>;
  refreshTray(this: void): void;
  cleanup(this: void): void;
} {
  let cleaned = false;
  const isLive = (): boolean => !cleaned;
  const lifetimeOwner = mountedEnvironmentOf(cx.window);
  let postRequest = 0;
  // Event ports are synchronous. Retain eager invocation and claim only
  // native Promise completion with the window's captured lifetime owner.
  function ownAction(start: () => unknown): void {
    const owner = mountedEnvironmentOf(cx.window) ?? lifetimeOwner;
    const completion = start();
    if (!(completion instanceof Promise)) return;
    if (owner) owner.retirement.own(completion);
    else
      void completion.catch(async (error: unknown) => {
        try {
          await console.warn("[beacon] action failed:", error);
        } catch {
          /* Headless diagnostics cannot create another failed action. */
        }
      });
  }
  // Every dialog Beacon raises is about this window's own feed/post — sheets,
  // not desktop-wide modals.
  const knownEvents = new Map<string, BeaconEvent>();
  const backfilled = new Set<string>();

  let subs: Subscription[] = [];
  let subSet = new Set<string>();
  let rosterRef: RosterPeer[] = [];
  let readIds = new Set<string>();
  let netStarted = false;

  const selectedFeed = signal("all"); // 'all' | 'mine' | 'public' | '<pubkey>'
  const selectedPostId = signal<string | null>(null);
  // Reader pane mode: what occupies the right column. "blank" mirrors the
  // classic boot state — the template shipped its yore-empty HIDDEN, and only
  // clearArticle() (sidebar change, post delete) revealed the message.
  const readerMode = signal<"blank" | "empty" | "article" | "compose">("blank");
  // Monotonic tick — bumped whenever list/sidebar data changed (classic
  // renderList/renderSidebar call sites map to bumps).
  const dataTick = signal(0);
  const bump = () => {
    if (!isLive()) return;
    dataTick.set(dataTick.get() + 1);
  };
  const statusText = signal("offline");
  // Toolbar full-text filter over the headline list (title + body).
  const searchQuery = signal("");
  // RSS feeds being fetched right now (subscription ids). A feed's first
  // import shows a loading state instead of an empty list.
  const rssLoading = signal<readonly string[]>([]);

  // ---- identity / naming helpers ------------------------------------
  function myPubkey(): string | null {
    const c = current();
    return c ? c.pubkey : null;
  }
  const shortPubkey = (pk: string) => (pk ? pk.slice(0, 8) : "????????");
  function nameForAuthor(feedId: string): string {
    const me = current();
    if (me && me.pubkey === feedId) return me.screenName || "You";
    const r = rosterRef.find((x) => x.pubkey === feedId);
    if (r && r.screenName) return r.screenName;
    const s = subs.find((x) => x.id === feedId);
    if (s && s.title) return s.title;
    // An RSS feed id is its URL — show it whole, not a hex-style stub.
    return isPeerFeedId(feedId) ? shortPubkey(feedId) : feedId;
  }
  function relTime(ts: number): string {
    const secs = Math.max(0, Math.round((now() - ts) / 1000));
    if (secs < 60) return `${String(secs)}s`;
    if (secs < 3600) return `${String(Math.floor(secs / 60))}m`;
    if (secs < 86400) return `${String(Math.floor(secs / 3600))}h`;
    return `${String(Math.floor(secs / 86400))}d`;
  }
  // RSS items carry real-world publish instants that need not relate to the
  // desktop's own (mockable) clock — show their calendar day, not an "ago".
  function timeLabel(ev: BeaconEvent): string {
    if (isPeerFeedId(ev.author)) return relTime(ev.ts);
    if (!ev.ts) return "";
    try {
      return new Date(ev.ts).toISOString().slice(0, 10);
    } catch {
      return "";
    }
  }
  function fullTime(ts: number): string {
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return "";
    }
  }

  // ---- feed selection / filtering -----------------------------------
  // Multiply-iterable snapshot of the known-events cache — feed-store.js
  // functions may walk it more than once per call (maybeBackfill/refreshAll
  // ask lastTsForAuthor once per roster peer), so a single-use Map iterator
  // isn't safe to share; each wrapper below takes its own fresh snapshot.
  const eventsSnapshot = (): BeaconEvent[] => [...knownEvents.values()];

  function eventsForFeed(feed: string): BeaconEvent[] {
    return eventsForFeedPure(eventsSnapshot(), feed, myPubkey() ?? "", subSet);
  }

  // Distinct authors we've ever seen on the network (from cached posts +
  // live presence), excluding ourselves — the auto-built feed directory.
  function discoveredFeeds(): { pubkey: string; online: boolean }[] {
    return discoveredFeedsPure(eventsSnapshot(), myPubkey() ?? "", rosterRef, nameForAuthor);
  }
  function unreadCountFor(feed: string): number {
    return unreadCountForPure(eventsSnapshot(), feed, myPubkey() ?? "", subSet, readIds);
  }
  function totalUnread(): number {
    return totalUnreadPure(eventsSnapshot(), myPubkey() ?? "", subSet, readIds);
  }

  // ---- status / tray -------------------------------------------------
  function updateStatus(): void {
    const peers = rosterRef.length;
    const unread = totalUnread();
    const bits = [networkState.get(), `${String(peers)} feed${peers === 1 ? "" : "s"} online`];
    if (unread) bits.push(`${String(unread)} unread`);
    statusText.set(bits.join(" · "));
  }

  function ensureTray(): void {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Beacon",
      icon: "px-rss-square",
    });
    tray.onClick(TRAY_ID, () => {
      ownAction(() => hooks.requestShow());
    });
  }
  function updateTrayBadge(): void {
    if (!tray.has(TRAY_ID)) return;
    const attention = totalUnread() > 0 && !cx.window.isShowing();
    untrack(() => {
      tray.update(TRAY_ID, { attention });
    });
  }
  const refresh = () => {
    if (!isLive()) return;
    bump();
    updateStatus();
    updateTrayBadge();
  };

  // ---- read state / posts --------------------------------------------
  async function setRead(id: string, read: boolean): Promise<void> {
    if (read) {
      readIds.add(id);
      await storeMarkRead(id);
    } else {
      readIds.delete(id);
      await storeMarkUnread(id);
    }
    if (isLive()) refresh();
  }

  async function copyPostLink(ev: BeaconEvent): Promise<void> {
    // P2P posts share a beacon: deep link; RSS items share the item's own link.
    const link = isPeerFeedId(ev.author)
      ? toExternalLink(`beacon:post?k=${ev.author}&id=${ev.id}`)
      : ev.link || ev.author;
    let copiedNotice: Promise<void> | undefined;
    try {
      const clipboard = availableClipboardWriter();
      if (!clipboard) throw new Error("Clipboard unavailable");
      await clipboard.writeText(link);
      copiedNotice = alertDialog("A link to this post has been copied to the clipboard.", {
        parent: cx.window,
        title: "Copy Link",
      });
    } catch {
      await promptDialog("Copy this link to share the post:", {
        parent: cx.window,
        title: "Copy Link",
        defaultValue: link,
      });
    }
    // The clipboard fallback handles clipboard failure, while the notice's
    // own asynchronous failure remains with the invoking action's owner.
    if (copiedNotice) await copiedNotice;
  }

  async function deletePost(ev: BeaconEvent): Promise<void> {
    const ok = await confirmDialog(
      "Delete this post? It's removed from your device, but peers who already received it keep their copy.",
      { parent: cx.window, title: "Delete Post", okLabel: "Delete" },
    );
    if (!ok) return;
    await deleteMyEvent(ev.id);
    if (!isLive()) return;
    knownEvents.delete(ev.id);
    readIds.delete(ev.id);
    if (selectedPostId.get() === ev.id) clearArticle();
    refresh();
  }

  async function openPost(id: string): Promise<void> {
    if (!isLive()) return;
    const ev = knownEvents.get(id);
    if (!ev) return;
    const request = ++postRequest;
    selectedPostId.set(id);
    if (!readIds.has(id)) {
      readIds.add(id);
      await storeMarkRead(id);
    }
    if (!isLive() || request !== postRequest) return;
    readerMode.set("article");
    refresh();
  }

  function clearArticle(): void {
    if (!isLive()) return;
    postRequest++;
    selectedPostId.set(null);
    readerMode.set("empty");
  }

  function openPostMenu(x: number, y: number, ev: BeaconEvent): void {
    const items: Menu[] = [
      readIds.has(ev.id)
        ? new Menu("Mark as unread").onClick(() => setRead(ev.id, false))
        : new Menu("Mark as read").onClick(() => setRead(ev.id, true)),
      new Menu("Copy link to post").onClick(() => copyPostLink(ev)),
    ];
    if (ev.author === myPubkey()) {
      items.push(new Menu().separator());
      items.push(new Menu("Delete post…").onClick(() => deletePost(ev)));
    }
    openContextMenu(x, y, new Menu().replaceItems(items), desktopEnvironment());
  }

  // ---- network event handling ---------------------------------------
  function onEvent(event: BeaconEvent): void {
    if (!isLive()) return;
    if (knownEvents.has(event.id)) return;
    knownEvents.set(event.id, event);
    refresh();
  }
  function onRoster(r: RosterPeer[]): void {
    if (!isLive()) return;
    rosterRef = r;
    bump();
    updateStatus();
    ownAction(() => maybeBackfill(r));
  }
  async function maybeBackfill(roster: RosterPeer[]): Promise<void> {
    await maybeBackfillPure(roster, subSet, eventsSnapshot(), backfilled, netBackfillFrom);
  }
  async function refreshAll(): Promise<number> {
    // Re-backfill every subscribed feed currently online.
    return refreshAllPure(rosterRef, subSet, eventsSnapshot(), netBackfillFrom);
  }

  // ---- subscriptions ------------------------------------------------
  async function refreshSubs(): Promise<void> {
    const fresh = await getSubs();
    if (!isLive()) return;
    subs = fresh;
    subSet = new Set(subs.map((s) => s.id));
    bump();
    updateStatus();
  }

  // ---- RSS backend ----------------------------------------------------
  // Poll every subscribed RSS feed: fetch, parse, persist new items into the
  // seen cache so they survive reload and share the P2P read-state machinery.
  async function refreshRssFeeds(): Promise<number> {
    let added = 0;
    for (const sub of subs.filter((s) => s.kind === "rss")) {
      if (!isLive()) break;
      rssLoading.set([...rssLoading.get(), sub.id]);
      try {
        const feed = await fetchRssFeed(sub.id);
        if (!isLive()) break;
        // Adopt the channel title when the subscription doesn't have one yet.
        if (feed.title && !sub.title) await doSubscribe(sub.id, feed.title, "rss");
        if (!isLive()) break;
        const changed: BeaconEvent[] = [];
        for (const item of feed.items) {
          // A stable guid can carry edited content (the blog's guid is the
          // post slug) — update in place when anything changed. Read state
          // keys on the id, so a correction doesn't re-flag the post unread.
          const prev = knownEvents.get(item.id);
          if (
            prev &&
            prev.title === item.title &&
            prev.body === item.body &&
            prev.ts === item.ts &&
            prev.link === item.link &&
            prev.format === item.format &&
            prev.baseUrl === item.baseUrl
          ) {
            continue;
          }
          knownEvents.set(item.id, item);
          changed.push(item);
        }
        added += changed.length;
        // Paint per feed, before persisting — a big first import shouldn't
        // wait for the cache write or for slower feeds.
        if (changed.length) refresh();
        await putManySeen(changed);
      } catch (err) {
        console.warn("[beacon] rss refresh failed", sub.id, err);
      } finally {
        const loading = rssLoading.get();
        const at = loading.indexOf(sub.id);
        if (isLive() && at >= 0)
          rssLoading.set([...loading.slice(0, at), ...loading.slice(at + 1)]);
      }
    }
    if (isLive() && added) refresh();
    return added;
  }

  async function subscribeRss(url: string): Promise<void> {
    await doSubscribe(url, "", "rss");
    await refreshSubs();
    await refreshRssFeeds();
  }

  // One-shot: pre-subscribe the built-in dev-blog feed (relative URL — the
  // feed ships with the site). The meta flag makes unsubscribing stick.
  const BLOG_FEED_URL = "blog/feed.xml";
  async function seedDefaultFeeds(): Promise<void> {
    try {
      if (await getMeta("rssBlogSeeded")) return;
      await setMeta("rssBlogSeeded", 1);
      await doSubscribe(BLOG_FEED_URL, "Development Blog", "rss");
    } catch (err) {
      console.warn("[beacon] seed default feeds failed", err);
    }
  }

  async function subscribeTo(pubkey: string): Promise<void> {
    const known = rosterRef.find((r) => r.pubkey === pubkey);
    await doSubscribe(pubkey, known?.screenName || "");
    backfilled.delete(pubkey);
    await maybeBackfill(rosterRef);
  }

  async function promptFollow(): Promise<void> {
    const raw = await promptDialog("Paste a feed's pubkey, a Beacon follow link, or an RSS URL:", {
      parent: cx.window,
      title: "Follow Feed",
      okLabel: "Follow",
    });
    if (!isLive() || raw == null) return;
    if (looksLikeFeedUrl(raw)) {
      await subscribeRss(raw.trim());
      if (!isLive()) return;
      selectedFeed.set(raw.trim());
      clearArticle();
      return;
    }
    const pubkey = parseFollowTarget(raw);
    if (!pubkey) {
      await alertDialog("That doesn't look like a feed pubkey, follow link, or RSS URL.", {
        parent: cx.window,
        title: "Follow Feed",
      });
      return;
    }
    if (pubkey === myPubkey()) {
      await alertDialog("That's your own feed.", { parent: cx.window, title: "Follow Feed" });
      return;
    }
    await subscribeTo(pubkey);
  }

  async function shareMyFeed(): Promise<void> {
    const pk = myPubkey();
    if (!pk) return;
    const link = toExternalLink(`beacon:follow?k=${pk}`);
    let copiedNotice: Promise<void> | undefined;
    try {
      const clipboard = availableClipboardWriter();
      if (!clipboard) throw new Error("Clipboard unavailable");
      await clipboard.writeText(link);
      copiedNotice = alertDialog("A link to your feed has been copied to the clipboard.", {
        parent: cx.window,
        title: "Share Feed",
      });
    } catch {
      await promptDialog("Copy this link to share your feed:", {
        parent: cx.window,
        title: "Share Feed",
        defaultValue: link,
      });
    }
    // The clipboard fallback handles clipboard failure, while the notice's
    // own asynchronous failure remains with the invoking action's owner.
    if (copiedNotice) await copiedNotice;
  }

  async function markFeedRead(feed: string): Promise<void> {
    const ids = eventsForFeed(feed)
      .map((e) => e.id)
      .filter((id) => !readIds.has(id));
    if (!ids.length) return;
    for (const id of ids) readIds.add(id);
    await markManyRead(ids);
    refresh();
  }

  // ---- commands -------------------------------------------------------
  const commands = [
    new Command("beacon.refresh", "Refresh")
      .icon("reload")
      .group("Feed")
      .tooltip("Refresh — catch up from online feeds")
      .onRun(() => {
        ownAction(() => refreshAll());
        ownAction(() => refreshRssFeeds());
      }),
    new Command("beacon.compose", "New Post")
      .icon("edit")
      .group("Feed")
      .tooltip("New post to your feed")
      .onRun(() => {
        openComposer();
      }),
    new Command("beacon.follow", "Follow…")
      .icon("plus")
      .group("Feed")
      .tooltip("Follow a feed by pubkey, link, or RSS URL")
      .onRun(() => promptFollow()),
    new Command("beacon.mark-all-read", "Mark All Read")
      .icon("check")
      .group("Feed")
      .onRun(() => markFeedRead(selectedFeed.get())),
    new Command("beacon.share-feed", "Copy Feed Link")
      .icon("link")
      .group("Share")
      .onRun(() => shareMyFeed()),
  ];
  for (const command of commands) cx.window.addCommand(command);
  cx.window.titleCommands(["beacon.share-feed"]);

  // ---- toolbar --------------------------------------------------------
  // Search sits at the trailing edge of the toolbar, after a flexible space.
  const searchField = new SearchField({ placeholder: "Search posts…" })
    .bindValue(searchQuery)
    .onInput((v) => {
      searchQuery.set(v);
    })
    .w(240)
    .minW(120)
    .h(22)
    .padY(0)
    .background(inputColor())
    .border(fg(0.25))
    .spellcheck(false);
  // The search field is a toolbar item beside the commands.
  cx.window.addToolbarItem(
    new ToolbarItem("beacon.search", "Search").icon("search").content(searchField),
  );
  cx.window.toolbar(
    [
      "beacon.refresh",
      "beacon.compose",
      "beacon.follow",
      "separator",
      "beacon.mark-all-read",
      "beacon.share-feed",
      "flexible-space",
      "beacon.search",
    ],
    { id: "main" },
  );

  // ---- sidebar --------------------------------------------------------
  // Per-item context menu: mark read / unsubscribe (subscriptions only).
  // Shared by every non-discover item (top items + subscriptions).
  function feedContextMenu(value: string): (e: SidebarItemContext) => void {
    return (e) => {
      const items: Menu[] = [new Menu("Mark feed read").onClick(() => markFeedRead(value))];
      if (subSet.has(value)) {
        items.push(new Menu().separator());
        items.push(
          new Menu("Unsubscribe").onClick(async () => {
            const ok = await confirmDialog(`Unsubscribe from “${nameForAuthor(value)}”?`, {
              parent: cx.window,
              title: "Unsubscribe",
            });
            if (!ok) return;
            await doUnsubscribe(value);
            if (selectedFeed.get() === value) {
              selectedFeed.set("all");
              clearArticle();
            }
          }),
        );
      }
      openContextMenu(e.clientX, e.clientY, new Menu().replaceItems(items), desktopEnvironment());
    };
  }
  function mkItem(value: string, label: string, count: number): SidebarItemSpec {
    return {
      id: value,
      label,
      badgeCount: count > 0 ? count : undefined,
    };
  }
  function mkDiscoverItem(f: { pubkey: string; online: boolean }): SidebarItemSpec {
    return {
      id: "discover:" + f.pubkey,
      label: nameForAuthor(f.pubkey),
      leadingDot: f.online,
      leadingDotTooltip: f.online ? "online now" : undefined,
      trailingIcon: "plus",
    };
  }

  const sidebar = bindWidget(() => {
    dataTick.get(); // rebuild on data change
    const active = selectedFeed.get();

    const groups: SidebarGroup[] = [
      {
        // Top (no header): All Items + Public Feeds + My Feed
        items: [
          mkItem("all", "All Items", unreadCountFor("all")),
          mkItem("public", "Public Feeds", unreadCountFor("public")),
          mkItem("mine", "My Feed", 0),
        ],
      },
      {
        header: "Subscriptions",
        items:
          subs.length === 0
            ? [{ id: "no-feeds", label: "No feeds yet", disabled: true }]
            : subs.map((s) => mkItem(s.id, nameForAuthor(s.id), unreadCountFor(s.id))),
      },
    ];

    // Discover — auto-built directory of every feed seen on the network
    // that you don't already follow. Online feeds float to the top.
    const discoverable = discoveredFeeds().filter((f) => !subSet.has(f.pubkey));
    if (discoverable.length) {
      groups.push({ header: "Discover", items: discoverable.map(mkDiscoverItem) });
    }

    // Throwaway signal — just seeds the initial [active] highlight; the real
    // pick logic runs off `onChange` (fires on every click, even a re-click,
    // matching the classic's unconditional sidebar-change → onSidebarPick).
    const railValue = signal(active);
    // The rail fills the Feeds dock panel and scrolls inside it. .noBorder()
    // drops yore-sidebar's own 1px border-right: the panel frame and the
    // dock's splitter draw the edges.
    return (
      new Sidebar(groups)
        .bindValue(railValue)
        .onChange((value) => {
          railValue.set(value);
        })
        .onChange((v) => {
          ownAction(() => onSidebarPick(v));
        })
        // Feeds (not Discover's suggestions) have a Mark read / Unsubscribe menu.
        .onItemContextMenu((context) => {
          if (!context.id.startsWith("discover:")) feedContextMenu(context.id)(context);
        })
        .grow()
        .minH(0)
        .scrollY()
        .noBorder()
    );
  })
    .flexCol()
    .grow()
    .minH(0);

  async function onSidebarPick(value: string): Promise<void> {
    if (value.startsWith("discover:")) {
      // Clicking a discoverable feed subscribes to it.
      const pubkey = value.slice("discover:".length);
      await subscribeTo(pubkey);
      // After subscribing, switch to that feed.
      if (!isLive()) return;
      selectedFeed.set(pubkey);
      clearArticle();
      return;
    }
    selectedFeed.set(value);
    clearArticle();
    bump();
  }

  // ---- headline list --------------------------------------------------
  // Renders one headline row. Event objects served out of `knownEvents` keep
  // stable identity across renders (onEvent only inserts once, never
  // mutates), so `each()` below only creates/disposes rows for events that
  // actually enter/leave the current feed — a mark-read elsewhere, a roster
  // tick, or an unrelated subscribe no longer rebuilds all ~500 rows (was a
  // bindWidget keyed on the same `dataTick` the whole app bumps on any
  // change). Per-row state that DOES need to react to those unrelated ticks
  // (unread dot/weight, the "who · when" meta line, which can change as the
  // roster/subs update author names) is wired with its own effect scoped to
  // this row's widgets, so only that row's DOM updates in place.
  function renderRow(ev: BeaconEvent, row: ListViewRow): ListViewRow {
    const isUnread = computed(() => {
      dataTick.get();
      return !readIds.has(ev.id);
    });

    const dot = new Badge().dot(7).mT(6);
    dot.own(effect(() => void dot.background(isUnread.get() ? accent(1) : transparent())));

    const title = new Text()
      .clip()
      .ellipsis()
      .nowrap()
      .text(ev.title || "(untitled)");
    title.own(
      effect(() => {
        if (isUnread.get()) title.weight(700);
        else title.weight("normal");
      }),
    );

    const meta = new Text().opacity(0.55).size(em(0.9)).clip().ellipsis().nowrap();
    meta.own(
      effect(() => {
        dataTick.get(); // roster/subs changes can update the author's display name
        meta.text(`${nameForAuthor(ev.author)} · ${timeLabel(ev)}`);
      }),
    );

    const main = new Box().minW(0).grow().child(title).child(meta);
    // items("start") overrides ListRow's centered default: this row's body
    // is a two-line title+meta stack, so the leading unread dot aligns to
    // the top (near the title's baseline via its own .mT(6)) rather than
    // centering against the full two-line height.
    row.leading(dot).rule().items("start").child(main);
    row.onRightClick((event) => {
      openPostMenu(event.x, event.y, ev);
    });
    return row;
  }

  const feedEvents = computed(() => {
    dataTick.get();
    return searchEvents(eventsForFeed(selectedFeed.get()), searchQuery.get());
  });
  const listEmpty = computed(() => feedEvents.get().length === 0);
  const emptyMessage = computed(() => {
    if (searchQuery.get().trim()) return "No matching posts. Try a different search.";
    const feed = selectedFeed.get();
    return feed === "mine"
      ? "You haven't posted yet. Use the compose button to publish."
      : feed === "public"
        ? "No public posts seen yet. They'll appear here as peers broadcast."
        : "No posts yet. Subscribe to a feed or wait for posts to arrive.";
  });
  // A first import of a feed (the dev blog is hundreds of posts) shows a
  // loading state rather than an empty list.
  const loadingTitle = computed(() => {
    const loading = rssLoading.get();
    if (!loading.length || !listEmpty.get()) return null;
    const feed = selectedFeed.get();
    if (feed !== "all" && !loading.includes(feed)) return null;
    dataTick.get(); // a feed's title can land while it loads
    if (feed !== "all") return nameForAuthor(feed);
    const firstLoadingFeed = loading[0];
    return firstLoadingFeed === undefined ? null : nameForAuthor(firstLoadingFeed);
  });
  const listRows = new ListView<string>()
    .noBorder()
    // Rows are a program's two-line posts, so the list windows only when
    // asked: without it every post's row was built and laid out, and each
    // splitter drag re-measured all of them (~200 ms a frame under Skia).
    .virtual({ estimateSize: 40, measureRows: true })
    // The compact scroll bar, like the Feeds panel's rail beside it.
    .thinScrollbar()
    .bindEmpty(emptyMessage)
    .bindValue(selectedPostId)
    .onChange((id) => {
      if (typeof id !== "string") return;
      ownAction(() => openPost(id));
    })
    .onRowNeeded(({ index, row }) => {
      const ev = itemAt(feedEvents.get(), index);
      if (ev) renderRow(ev, row);
    })
    .bindRows(computed(() => feedEvents.get().map((ev) => ({ id: ev.id, label: ev.title || "" }))))
    .grow()
    .minH(0)
    .bindVisible(computed(() => loadingTitle.get() === null));
  const listLoading = new Box()
    .grow()
    .minH(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(12)
    .p(12)
    .child(new Progress().w(160))
    .child(
      new Text()
        .opacity(0.7)
        .textAlign("center")
        .bindText(computed(() => `Loading ${loadingTitle.get() ?? ""}…`)),
    )
    .bindVisible(computed(() => loadingTitle.get() !== null));
  // no border-right — the SplitView's divider replaces it
  const list = new Box().flexCol().minH(0).child(listLoading).child(listRows);

  // ---- reader pane ----------------------------------------------------
  function articlePane(ev: BeaconEvent): Widget {
    const metaRow = new Box().marginX(14).mB(8).opacity(0.6).borderBottom(fg(0.15)).padB(8);
    metaRow.child(
      new Text(
        `${nameForAuthor(ev.author)} · ${isPeerFeedId(ev.author) ? fullTime(ev.ts) : timeLabel(ev)}`,
      ).style("inline"),
    );
    // Offer a one-click subscribe when reading an unfollowed author (e.g.
    // from the Public Feeds firehose).
    if (ev.author !== myPubkey() && !subSet.has(ev.author) && isPeerFeedId(ev.author)) {
      metaRow.child(new Text(" ").style("inline"));
      metaRow.child(
        new Button()
          .text("Subscribe")
          .minW(0)
          .mL(4)
          .padY(1)
          .padX(8)
          .onClick(async () => {
            await subscribeTo(ev.author);
            bump();
          }),
      );
    }
    const frame = articleBody(ev.body || "", ev.format, ev.baseUrl);

    return (
      new Box()
        .flexCol()
        .h(percent(100))
        .child(
          new Text(ev.title || "(untitled)").style("heading1").mT(12).marginX(14).mB(4).size(20),
        )
        .child(metaRow)
        // items("stretch") undoes flexRow's align-items:center — the classic
        // .bc-article-body stretched the iframe to the full remaining height.
        .child(new Box().grow().minH(0).flexRow().items("stretch").child(frame))
    );
  }

  // ---- composer ---------------------------------------------------------
  function composerPane(): Widget {
    const composeTab = signal("write");
    // Classic .bc-compose-title declared font-size 1.2em, but base.css
    // input[type="text"] (0-1-1) out-specified it — the input PAINTED at the
    // base 14px face. Port what painted; only the padding override was live.
    const titleInput = new Input()
      .wFull()
      .flexNone()
      .h(24)
      .minH(24)
      .padY(4)
      .padX(6)
      .size(14)
      .foreground(fg(0.9))
      .placeholder("Post title")
      .maxLen(200);
    const body = new TextArea()
      .grow()
      .minH(0)
      .resize("none")
      .foreground(fg(0.9))
      .placeholder("Write your post… Markdown supported.");
    const preview = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .wFull()
      .border(fg(0.2))
      .background(bgWindow());
    const canPublish = signal(false);
    const sync = () => {
      canPublish.set(titleInput.getValue().trim().length > 0);
    };
    titleInput.onInput(sync);
    body.onInput(sync);

    const publish = new Button()
      .text("Publish")
      .bindEnabled(computed(() => canPublish.get()))
      .onClick(async () => {
        const title = titleInput.getValue().trim();
        if (!title) return;
        canPublish.set(false);
        try {
          const ev = (await netPost(title, body.getValue())) as BeaconEvent;
          await openPost(ev.id); // show the freshly published post
        } catch (err) {
          console.error("[Beacon] publish failed", err);
          canPublish.set(true);
        }
      });
    publish.own(effect(() => void publish.opacity(canPublish.get() ? 1 : 0.5)));
    publish.own(effect(() => void publish.cursor(canPublish.get() ? "pointer" : "default")));

    // Write ↔ Preview: refresh the document when switching to Preview.
    body.bindHidden(computed(() => composeTab.get() === "preview"));
    preview.bindHidden(computed(() => composeTab.get() !== "preview"));
    preview.own(
      effect(() => {
        if (composeTab.get() === "preview") {
          // Dispose the previous reader when switching between Markdown and HTML.
          for (const child of preview.childNodes.slice()) child.dispose();
          preview.replaceChildren([articleBody(body.getValue() || "", "md")]);
        } else {
          queueMicrotask(() => {
            if (body.lifecycle === "mounted") body.focus();
          });
        }
      }),
    );

    const pane = new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .padY(10)
      .padX(12)
      .gap(8)
      .background(bgWindow())
      .child(titleInput)
      .child(
        new Box().child(
          new Segmented(
            [
              { value: "write", label: "Write" },
              { value: "preview", label: "Preview" },
            ],
            { variant: "subtle" },
          )
            .bindValue(composeTab)
            .onChange((value) => {
              composeTab.set(value);
            }),
        ),
      )
      .child(body)
      .child(preview)
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .child(
            new Button().text("Cancel").onClick(() => {
              closeComposer();
            }),
          )
          .child(publish),
      );
    queueMicrotask(() => titleInput.focus());
    return pane;
  }

  function openComposer(): void {
    postRequest++;
    readerMode.set("compose");
  }
  function closeComposer(): void {
    // Restore whatever the reader was showing before.
    const sel = selectedPostId.get();
    if (sel && knownEvents.has(sel)) readerMode.set("article");
    else readerMode.set("empty");
  }

  const reader = new Box()
    .relative()
    .scrollY()
    .grow() // fills the remaining row width as the inner SplitView's pane B
    .minW(0)
    .child(
      bindWidget(() => {
        const mode = readerMode.get();
        if (mode === "blank") return new Box();
        if (mode === "compose") return composerPane();
        if (mode === "article") {
          dataTick.get(); // subscribe state affects the Subscribe button
          const sel = selectedPostId.get();
          const ev = sel ? knownEvents.get(sel) : null;
          if (ev) return articlePane(ev);
        }
        // osStyle({overlay:true}) matches the real OS <yore-empty>[data-overlay]
        // pixel-for-pixel — the plain EmptyState recipe above is a different,
        // toolkit-native look.
        return new EmptyState("Select a post to read.", { overlay: true });
      })
        .flexCol()
        .h(percent(100)),
    );

  // ---- deep links -----------------------------------------------------
  async function openUrl(url: string): Promise<void> {
    // beacon:post?k=<hex>&id=<id> — open a specific post (deep link).
    if (!isLive()) return;
    const postId = /[?&]id=([0-9a-f]{64})/.exec(url || "")?.[1];
    const author = parseFollowTarget(url);
    if (postId) {
      if (knownEvents.has(postId)) {
        await openPost(postId);
      } else if (author && author !== myPubkey()) {
        // Don't have it cached — subscribe to the author so it backfills,
        // then open it once it arrives.
        await doSubscribe(author, "");
        if (!isLive()) return;
        backfilled.delete(author);
        await maybeBackfill(rosterRef);
        if (!isLive()) return;
        if (knownEvents.has(postId)) await openPost(postId);
        else selectedFeed.set(author);
        bump();
      }
      return;
    }
    // beacon:follow?k=<hex> — subscribe to a feed by pubkey.
    if (author && author !== myPubkey()) {
      await subscribeTo(author);
      if (!isLive()) return;
      selectedFeed.set(author);
      bump();
    }
  }

  // ---- start ----------------------------------------------------------
  const offSubs = busOn(TOPIC_SUBS_CHANGED, () => {
    ownAction(() => refreshSubs());
  });
  const offNet = networkState.on(() => {
    updateStatus();
  });
  // Badge follows window visibility (tray attention clears when visible).
  effect(() => {
    cx.window.isShowing();
    updateTrayBadge();
  });
  ensureTray();

  async function startNetwork(): Promise<void> {
    // Hydrate from cache first so the reader isn't empty pre-connect.
    const freshReadIds = await getReadIds();
    if (!isLive()) return;
    readIds = freshReadIds;
    const cached = (await getSeen({ limit: 500 })) as BeaconEvent[];
    if (!isLive()) return;
    for (const ev of cached) knownEvents.set(ev.id, ev);
    await seedDefaultFeeds();
    if (!isLive()) return;
    await refreshSubs();
    if (!isLive()) return;
    refresh();
    // RSS feeds poll over plain fetch — no P2P network needed, so kick this
    // off before (and regardless of) the Trystero connect below.
    ownAction(() => refreshRssFeeds());
    if (netStarted) return;
    netStarted = true;
    // The net module's JSDoc types the callbacks loosely (object) — adapt.
    await netStart({
      onEvent: (e: object) => {
        onEvent(e as BeaconEvent);
      },
      onRoster: (r: object[]) => {
        onRoster(r as RosterPeer[]);
      },
    });
    if (isLive()) updateStatus();
  }
  ownAction(() => startNetwork().catch((e: unknown) => console.warn("[beacon] start:", e)));

  // ---- assembly ---------------------------------------------------------
  // The headline list and reader share a plain SplitView (`slotPx` is the
  // classic 240px grid track, divider included); the feeds rail is a dock
  // panel beside them that can move, float, auto-hide or close.
  const listSplit = new SplitView(list, reader, {
    persistKey: "beacon.list.w",
    slotPx: 240,
    min: 180,
    max: 520,
  });
  const dock = new DockLayout({ persistKey: "beacon.dock", defaultLayout: BEACON_DEFAULT_LAYOUT })
    .panel({ id: "feeds", title: "Feeds", icon: "rss-square", minWidth: 140, content: sidebar })
    .floating()
    .center(listSplit)
    .grow()
    .minW(0)
    .minH(0);

  const rssBusy = computed(() => rssLoading.get().length > 0);
  const status = new StatusBar()
    .child(new Text().selectable().bindText(statusText))
    .child(
      new Throbber()
        .flexNone()
        .mL(6)
        .bindLoading(rssBusy)
        .bindVisible(rssBusy)
        .tooltip("Updating feeds…")
        .ariaLabel("Updating feeds"),
    )
    .child(new Spacer())
    .child(dock.panelsButton());

  const root = cx.window;
  root.fill().minH(0).child(dock).child(status);

  function cleanup(): void {
    if (cleaned) return;
    cleaned = true;
    tray.remove(TRAY_ID);
    offSubs();
    offNet();
    ownAction(() => netStop());
    netStarted = false;
  }

  return { root, openUrl, refreshTray: updateTrayBadge, cleanup };
}

export function buildBeaconView(window: Window, hooks: { requestShow(): unknown }): BeaconView {
  const {
    handle: { openUrl, refreshTray, cleanup },
    dispose,
  } = mountView(window, (cx) => beaconView(cx, hooks));
  return {
    openUrl,
    refreshTray,
    dispose: () => {
      dispose();
      cleanup();
    },
  };
}
