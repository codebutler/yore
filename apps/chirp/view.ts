import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// view.ts — Chirp's main window: a narrow pager. Top to bottom: the
// "What's happening?" line (an action — it opens the New Chirp window), the
// view tabs (Home, Network, Mentions, Messages, then Find and Me — your own
// card over your notes, bookmarks and lists — pinned at the end), a
// breadcrumb band while you are drilled into a thread / profile / #tag /
// list, the body, and the status bar. There is no titlebar menu: everything
// is somewhere in the window. Where the window is lives
// in nav.ts; posting, replying and quoting pop out into compose-view.ts
// windows that index.ts mounts. The feed is a signal-backed `each()` list of
// post rows — retention keyed on the (immutable) event objects, so a live
// prepend keeps every existing row's scroll/hover.

import {
  Menu,
  Badge,
  Box,
  Button,
  EmptyState,
  Icon,
  Input,
  StatusBar,
  TextArea,
  VideoPlayer,
  AudioPlayer,
  MediaControls,
  each,
  em,
  accentColor as accent,
  foregroundColor as fg,
  inputColor,
  windowColor as bgWindow,
  transparentColor as transparent,
  autoLength,
  percent,
  type MediaPlayer,
  Style,
  Text,
  Image,
  Segmented,
  type SegmentedOption,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import { saveMediaSource } from "../../sdk/system/media-save.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { liveMenu, openMenu } from "../../sdk/gui/menu.ts";
import * as tray from "../../sdk/system/tray.ts";
import { confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { now } from "../../sdk/std/time.ts";
import { setLastReadTs } from "./service/store.ts";
import { getMedia, hasMedia } from "./service/store.ts";
import {
  react as netReact,
  repost as netRepost,
  requestMedia as netRequestMedia,
  resolveMention,
  search as netSearch,
  deleteNote as netDelete,
} from "./service/net.ts";
import { SUGGESTED_FOLLOWS } from "./service/suggested-follows.ts";
import {
  decodeNpubOrHex,
  directMessages,
  sendDm,
  verifyNip05,
  type DirectMessage,
  type Nip05Status,
} from "../../sdk/system/nostr.ts";
import { mediaKind } from "./service/media.ts";
import {
  addToList,
  createList,
  deleteList,
  getLists,
  removeFromList,
  renameList,
  follow as doFollow,
  unfollow as doUnfollow,
  block as doBlock,
  unblock as doUnblock,
  mute as doMute,
  unmute as doUnmute,
  bookmark as doBookmark,
  unbookmark as doUnbookmark,
  getBookmarks,
  type AuthorList,
} from "./service/lists.ts";
import {
  linkLabel,
  NOTIF_GLYPH,
  NOTIF_VERB,
  relTime,
  shortPubkey,
  snippet,
} from "./chirp-model.ts";
import { openEditProfile, openChirpSettings } from "./chirp-window.ts";
import { chirpAvatar } from "./avatar.ts";
import { createChirpNav, type TabKey, type ViewKey } from "./nav.ts";
import type { ComposeRequest } from "./compose-view.ts";
import type { ChirpEvent, ChirpStore, Notification } from "./store.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

/** NIP-25 reaction picker contents (+ is the default like). */
const REACTION_EMOJIS = ["+", "❤️", "😂", "🔥", "👍", "🎉"] as const;

// Linkify token regex — a mention/hashtag not preceded by a word char.
const TOKEN_RE = /(^|[^\w])([@#])([A-Za-z0-9_]{1,32})/g;
function requiredCapture(match: RegExpExecArray, index: number, label: string): string {
  const value = match[index];
  if (value === undefined) throw new Error(`Missing Chirp ${label} capture`);
  return value;
}

const TRAY_ID = "chirp";

/** The feeds whose rows wash in when they arrived since you last left them. */
const FEED_TABS = ["home", "network"] as const;
type FeedTab = (typeof FEED_TABS)[number];

export interface ChirpViewOpts {
  store: ChirpStore;
  /** Opens a New Chirp / Re: / Quote: window (index.ts mounts it). */
  compose(request: ComposeRequest): unknown;
}

export interface ChirpViewHandle {
  root: Window;
  dispose(): void;
  openNotifications(): void;
  openProfileByPk(pk: string): void;
  openMessages(pk?: string): void;
  openThread(id: string): void;
  bumpStatus(): void;
  refreshLists(): void;
}

export function buildChirpView(window: Window, opts: ChirpViewOpts): ChirpViewHandle {
  const { handle: h, dispose } = mountView(window, (cx) => chirpView(cx, opts));
  return {
    root: h.root,
    dispose,
    openNotifications: h.openNotifications,
    openProfileByPk: h.openProfileByPk,
    openMessages: h.openMessages,
    openThread: h.openThread,
    bumpStatus: h.bumpStatus,
    refreshLists: h.refreshLists,
  };
}

function chirpView(cx: ViewCx, opts: ChirpViewOpts) {
  const store = opts.store;
  let live = true;
  const isLive = (): boolean => live;
  function ownAction(start: () => Promise<unknown>): void {
    const environment = mountedEnvironmentOf(cx.window);
    const completion = start();
    if (environment) environment.retirement.own(completion);
    else
      void completion.catch((error: unknown) => {
        try {
          console.error("[Chirp] action failed", error);
        } catch {
          /* Headless reporting must not create another rejected action. */
        }
      });
  }
  const mediaUrls = new Set<string>(); // post <video>/<audio> URLs, revoked on dispose
  const nav = createChirpNav("home");

  // ---- Per-view state ---------------------------------------------------------
  const profilePk = signal<string | null>(null);
  const threadRoot = signal<ChirpEvent | null>(null);
  const hashtagTag = signal<string | null>(null);
  const openListId = signal<string | null>(null);
  const listMeta = signal<AuthorList | null>(null);
  const listMembers = computed(
    () => new Set<string>((listMeta.get()?.members ?? []).map((m) => m.pubkey)),
  );
  const listsSig = signal<AuthorList[]>([]);
  const statusVersion = signal(0);
  const dmPeer = signal("");
  const dmDraft = signal("");
  const dmVersion = signal(0);
  // The DMs with the peer typed above: re-read (the service answers
  // asynchronously) whenever the peer or the list changes.
  const dmList = signal<DirectMessage[]>([]);
  effect(() => {
    dmVersion.get();
    const pk = decodeNpubOrHex(dmPeer.get() || "");
    ownAction(() =>
      directMessages(pk || undefined).then(
        (list) => {
          if (isLive()) dmList.set(list);
        },
        () => {
          if (isLive()) dmList.set([]);
        },
      ),
    );
  });
  const bookmarksVersion = signal(0);
  const bookmarkIds = signal<string[]>([]);

  async function refreshBookmarks(): Promise<void> {
    const ids = await getBookmarks();
    if (!isLive()) return;
    bookmarkIds.set(ids);
    bookmarksVersion.set(bookmarksVersion.get() + 1);
  }
  ownAction(refreshBookmarks);
  ownAction(() => Promise.resolve().then(() => refreshLists()));

  // The newest note each feed showed when you last left it: rows newer than
  // that wash in as new. Clock-free (a note's own time against a note's own
  // time), so the desktop's pinned date cannot skew it.
  const seenUpTo = signal<Partial<Record<FeedTab, number>>>({});
  const feedOf: Record<FeedTab, () => ChirpEvent[]> = {
    home: () => store.following(),
    network: () => store.firehose(),
  };
  let lastView: ViewKey = nav.view.get();

  function me() {
    return store.me();
  }

  function avatar(pk: string, size: number, onClick?: () => void): Image {
    return chirpAvatar(store, pk, size, onClick);
  }

  // Linkified text → inline spans with clickable mention/hashtag tokens.
  function linkify(str: string): Box {
    const box = new Box().preWrap().wordBreak("break-word");
    if (str) {
      TOKEN_RE.lastIndex = 0;
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = TOKEN_RE.exec(str)) !== null) {
        const pre = requiredCapture(m, 1, "prefix");
        const sigil = requiredCapture(m, 2, "sigil");
        const word = requiredCapture(m, 3, "token");
        const start = m.index + pre.length;
        if (start > last) box.child(new Text(str.slice(last, start)).style("inline"));
        if (sigil === "@") {
          const pk = resolveMention(word) || "";
          const span = new Text("@" + word).style("inline").foreground(accent(1));
          if (pk) {
            span
              .cursor("pointer")
              .hover(new Style().underline())
              .onClick(() => {
                openProfile(pk, word);
              });
          }
          box.child(span);
        } else {
          const tag = word.toLowerCase();
          box.child(
            new Text("#" + word)
              .style("inline")
              .foreground(accent(1))
              .cursor("pointer")
              .hover(new Style().underline())
              .onClick(() => {
                openHashtag(tag);
              }),
          );
        }
        last = m.index + m[0].length;
      }
      if (last < str.length) box.child(new Text(str.slice(last)).style("inline"));
    }
    return box;
  }

  // A post's media attachment — an <img>/<video>/<audio> loaded on demand.
  function mediaWidget(ev: ChirpEvent): Box {
    const slot = new Box().mT(5);
    const media = ev.media;
    if (!media || !media.hash) return slot;
    const kind = mediaKind(media.mime) || "image";
    let slotLive = true;
    const isSlotLive = (): boolean => slotLive;
    slot.own(() => {
      slotLive = false;
    });
    ownAction(async () => {
      let rec = (await hasMedia(media.hash)) ? await getMedia(media.hash) : null;
      if (!rec) rec = await netRequestMedia(ev.author, media.hash);
      if (!rec || !isSlotLive()) return;
      const url = URL.createObjectURL(rec.blob);
      if (kind === "video" || kind === "audio") {
        mediaUrls.add(url);
        slot.own(() => {
          if (mediaUrls.delete(url)) URL.revokeObjectURL(url);
        });
      }
      if (kind === "video") {
        slot.child(
          mediaSlot(
            new VideoPlayer().source(url).maxW(percent(100)).maxH(240),
            media.hash,
            media.mime,
          ),
        );
      } else if (kind === "audio") {
        slot.child(mediaSlot(new AudioPlayer().source(url), media.hash, media.mime));
      } else {
        const img = new Image()
          .lazy()
          .fill()
          .pixelated()
          .source(url)
          .maxW(percent(100))
          .maxH(240)
          .border(fg(0.2))
          .cursor("zoom-in");
        // Reclaim this object URL as soon as the bitmap is decoded (or fails).
        // `onLoad`/`onError` fire for the widget's whole lifetime, not once, so
        // the reclaim is guarded: exactly one revoke per URL this closure owns,
        // whichever outcome lands first and however many loads follow.
        let reclaimed = false;
        const reclaim = () => {
          if (reclaimed) return;
          reclaimed = true;
          URL.revokeObjectURL(url);
        };
        slot.own(reclaim);
        img.onLoad(reclaim).onError(reclaim);
        slot.child(img);
      }
    });
    return slot;
  }

  function mediaSlot(media: MediaPlayer, hash: string, mime: string): Box {
    const slot = new Box().flexCol().gap(4).wFull().maxW(480);
    if (media.mediaType === "audio") media.h(0);
    slot
      .child(media)
      .child(
        new MediaControls(media).onDownload(() =>
          saveMediaSource(
            media,
            `chirp-${hash.slice(0, 8)}.${mime.split("/")[1]?.split(";")[0] || "bin"}`,
          ),
        ),
      );
    return slot;
  }

  function quoteCard(target: ChirpEvent | undefined): Box {
    const card = new Box().border(fg(0.2)).background(inputColor()).padX(6).padY(4).mT(4);
    if (!target) return card.opacity(0.5).child(new Text("post unavailable").style("inline"));
    const name = store.nameForAuthor(target.author) || shortPubkey(target.author);
    return card
      .child(
        new Box()
          .flexRow()
          .items("center")
          .gap(5)
          .child(avatar(target.author, 16))
          .child(new Text(name).style("bold"))
          .child(new Text(relTime(target.ts, now())).style("inline").opacity(0.5).mL(autoLength())),
      )
      .child(linkify(target.text || "").mT(2))
      .cursor("pointer")
      .onClick(() => {
        openThread(target);
      });
  }

  // One of a row's actions: a small glyph with a count beside it.
  function actionButton(glyph: string, label: string, count?: ReadSignal<string>): Button {
    const btn = new Button()
      .look("ghost")
      .inlineFlex()
      .items("center")
      .gap(3)
      .padX(3)
      .padY(1)
      .size(12)
      .foreground(fg(0.55))
      .hover(new Style().foreground(fg(0.95)))
      .tooltip(label)
      .ariaLabel(label)
      .child(new Icon(glyph).w(14).h(14));
    if (count) btn.child(new Text().style("inline").tabularNums().bindText(count));
    return btn;
  }

  function postMenu(target: ChirpEvent): Menu {
    const name = store.nameForAuthor(target.author) || shortPubkey(target.author);
    const items: Menu[] = [
      new Menu("Open Thread").icon("message").onClick(() => {
        openThread(target);
      }),
      new Menu("View " + name + "'s Profile").icon("user").onClick(() => {
        openProfile(target.author, name);
      }),
    ];
    const m = me();
    if (m && target.author === m.pubkey) {
      items.push(
        new Menu().separator(),
        new Menu("Delete…").icon("trash").onClick(async () => {
          const ok = await confirmDialog(
            "Publish a deletion request (NIP-09)?\n\n" +
              "Relays and other clients may keep a copy. This does not guarantee erasure from the internet.",
            { parent: cx.window, title: "Request deletion", okLabel: "Request delete" },
          );
          if (!ok) return;
          try {
            await netDelete([target.id]);
          } catch (e) {
            console.error("[Chirp] delete failed", e);
          }
        }),
      );
    } else {
      items.push(
        new Menu().separator(),
        new Menu("Mute " + name).onClick(async () => {
          await doMute(target.author, name);
        }),
      );
    }
    return new Menu().replaceItems(items);
  }

  function postCard(ev: ChirpEvent, feed?: FeedTab): Box {
    const row = new Box().flexRow().items("start").gap(8).padX(8).padT(7).padB(5);
    const card = new Box().flexCol().borderBottom(fg(0.08));
    if (feed) {
      const fresh = computed(() => {
        const seen = seenUpTo.get()[feed];
        return seen !== undefined && ev.ts > seen;
      });
      card
        .relative()
        .bindBackground(computed(() => (fresh.get() ? accent(0.12) : transparent())))
        .child(
          new Box()
            .absolute()
            .left(0)
            .top(0)
            .bottom(0)
            .w(2)
            .background(accent(1))
            .bindVisible(fresh),
        );
    }
    const displayName = store.nameForAuthor(ev.author) || shortPubkey(ev.author);

    // A repost shows who reposted above the original, which the row is about.
    const target = ev.kind === "repost" ? store.knownEvents.get(ev.target || "") : ev;
    if (ev.kind === "repost") {
      card.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .opacity(0.6)
          .size(11)
          .padT(5)
          .padL(48)
          .child(new Icon("repeat").w(12).h(12))
          .child(
            new Text()
              .style("inline")
              .bindText(
                computed(
                  () =>
                    (store.nameForAuthor(ev.author) || displayName) +
                    (ev.comment ? " quoted" : " reposted"),
                ),
              ),
          ),
      );
      row.padT(2);
      if (!target) {
        card.child(row.child(quoteCard(undefined).grow()));
        return card;
      }
      if (ev.comment) {
        // A quote: the comment is the reposter's note, the original quoted.
        card.child(
          row
            .child(
              avatar(ev.author, 32, () => {
                openProfile(ev.author, displayName);
              }),
            )
            .child(
              new Box()
                .grow()
                .minW(0)
                .child(header(ev.author, displayName, ev))
                .child(linkify(ev.comment).mT(1))
                .child(quoteCard(target))
                .child(actions(target)),
            ),
        );
        return card;
      }
    }
    if (!target) return card;
    const author = target.author;
    const name = store.nameForAuthor(author) || shortPubkey(author);
    const body = new Box()
      .grow()
      .minW(0)
      .child(header(author, name, target))
      .child(linkify(target.text || "").mT(1));
    if (target.media) body.child(mediaWidget(target));
    body.child(actions(target));
    card.child(
      row
        .child(
          avatar(author, 32, () => {
            openProfile(author, name);
          }),
        )
        .child(body),
    );
    return card;
  }

  function header(author: string, name: string, ev: ChirpEvent): Box {
    return new Box()
      .flexRow()
      .items("baseline")
      .gap(5)
      .child(
        // Reactive: an author's profile (and so their name) often lands after
        // their notes.
        new Text()
          .style("bold")
          .flexNone()
          .cursor("pointer")
          .hover(new Style().underline())
          .bindText(computed(() => store.nameForAuthor(author) || name))
          .onClick(() => {
            openProfile(author, name);
          }),
      )
      .child(new Text("@" + shortPubkey(author)).style("inline").opacity(0.5).ellipsis().minW(0))
      .child(
        // The time is the note's permalink, as on a 2001 weblog.
        new Text(relTime(ev.ts, now()))
          .style("inline")
          .opacity(0.5)
          .flexNone()
          .mL(autoLength())
          .cursor("pointer")
          .hover(new Style().underline())
          .tooltip("Open thread")
          .onClick(() => {
            openThread(ev);
          }),
      );
  }

  function actions(target: ChirpEvent): Box {
    const id = target.id;
    const bookmarked = signal(false);
    ownAction(() =>
      getBookmarks().then((ids) => {
        if (isLive()) bookmarked.set(ids.includes(id));
      }),
    );
    const like = actionButton(
      "heart",
      "Like",
      computed(() => String(store.likeCount(id))),
    )
      .bindForeground(computed(() => (store.likedByMe(id) ? accent(1) : fg(0.55))))
      .onClick((e) => {
        const items: Menu[] = REACTION_EMOJIS.map((emoji) =>
          new Menu(emoji === "+" ? "+ Like" : emoji).onClick(async () => {
            if (emoji === "+" && store.likedByMe(id)) return;
            await netReact(id, target.author, emoji);
          }),
        );
        openMenu(
          { x: e.left, y: e.bottom, menu: new Menu().replaceItems(items) },
          desktopEnvironment(),
        );
      });
    const repost = actionButton(
      "repeat",
      "Repost",
      computed(() => String(store.repostCount(id))),
    ).onClick((e) => {
      openMenu(
        {
          x: e.left,
          y: e.bottom,
          menu: new Menu().replaceItems([
            new Menu("Repost")
              .icon("repeat")
              .onClick(() => netRepost(target.id, target.author, "")),
            new Menu("Quote…").icon("edit").onClick(() => opts.compose({ kind: "quote", target })),
          ]),
        },
        desktopEnvironment(),
      );
    });
    const bookmark = actionButton("bookmark", "Bookmark")
      .bindForeground(computed(() => (bookmarked.get() ? accent(1) : fg(0.55))))
      .onClick(async () => {
        if (bookmarked.get()) {
          await doUnbookmark(id);
          bookmarked.set(false);
        } else {
          await doBookmark(id);
          bookmarked.set(true);
        }
        await refreshBookmarks();
      });
    return new Box()
      .flexRow()
      .items("center")
      .gap(10)
      .mT(3)
      .mL(-3)
      .child(
        actionButton(
          "message",
          "Reply",
          computed(() => String(store.replyCount(id))),
        ).onClick(() => opts.compose({ kind: "reply", target })),
      )
      .child(repost)
      .child(like)
      .child(bookmark)
      .child(actionButton("more-h", "More").mL(autoLength()).noMenuCaret().menu(postMenu(target)));
  }

  // ---- Feed view shells -----------------------------------------------------
  function feedList(feedSig: ReadSignal<ChirpEvent[]>, feed?: FeedTab): Box {
    return new Box()
      .grow()
      .minH(0)
      .scrollY()
      .child(each(feedSig, (ev) => postCard(ev, feed), new Box().flexCol()));
  }

  // An empty feed's note: a glyph, a line, and (when there is one) the next step.
  function emptyPanel(glyph: string, text: string, action?: Button): Box {
    const panel = new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .gap(10)
      .p(20)
      .child(new Icon(glyph).w(40).h(40).foreground(accent(0.6)))
      .child(new Text(text).textAlign("center").opacity(0.7).maxW(240));
    if (action) panel.child(action);
    return panel;
  }

  function feedWithEmpty(
    feedSig: ReadSignal<ChirpEvent[]>,
    empty: Box | string,
    feed?: FeedTab,
  ): Box {
    const box = new Box().grow().minH(0).relative().child(feedList(feedSig, feed));
    const isEmpty = computed(() => feedSig.get().length === 0);
    box.child(
      (typeof empty === "string" ? new EmptyState(empty, { overlay: true }) : empty).bindVisible(
        isEmpty,
      ),
    );
    return box;
  }

  function viewShell(key: ViewKey): Box {
    return new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .bindVisible(computed(() => nav.view.get() === key));
  }

  // ---- Navigation actions ---------------------------------------------------
  function openProfile(pk: string, name: string): void {
    const m = me();
    if (m && m.pubkey === pk) {
      nav.selectTab("me");
      return;
    }
    if (nav.view.get() === "profile" && profilePk.get() === pk) return;
    profilePk.set(pk);
    nav.drill("profile", store.nameForAuthor(pk) || name || shortPubkey(pk));
  }

  function openThread(ev: ChirpEvent): void {
    threadRoot.set(ev);
    nav.drill("thread", "Thread");
  }

  function openHashtag(tag: string): void {
    hashtagTag.set(tag);
    nav.drill("hashtag", "#" + tag);
  }

  const readBeforeVisit = signal(store.lastReadTs.get());
  function markNotificationsRead(): void {
    readBeforeVisit.set(store.lastReadTs.get());
    const t = now();
    store.lastReadTs.set(t);
    ownAction(() => setLastReadTs(t));
  }

  // ---- Home / Network ---------------------------------------------------------
  const followingView = viewShell("home").child(
    feedWithEmpty(
      computed(() => store.following()),
      emptyPanel(
        "user-plus",
        SUGGESTED_FOLLOWS.length
          ? "Nobody on your list yet. Follow a few people and their chirps land here."
          : "Nobody on your list yet. Find people on Network, open their profile, and Follow.",
        new Button("Browse Network…").onClick(() => {
          nav.selectTab("network");
        }),
      ),
      "home",
    ),
  );

  const firehoseView = viewShell("network").child(
    feedWithEmpty(
      computed(() => store.firehose()),
      emptyPanel("globe", "Listening to the relays… public notes show up here as they arrive."),
      "network",
    ),
  );

  // ---- Mentions (every notification: replies, mentions, likes, reposts) -------
  const notificationsBody = new Box()
    .grow()
    .minH(0)
    .relative()
    .child(
      new Box()
        .grow()
        .minH(0)
        .scrollY()
        .child(
          each(
            computed(() => store.notifications()),
            notifRow,
            new Box().flexCol(),
          ),
        ),
    );
  notificationsBody.child(
    emptyPanel(
      "at-sign",
      "Replies, mentions, likes and reposts of your chirps show up here.",
    ).bindVisible(computed(() => store.notifications().length === 0)),
  );
  const notificationsView = viewShell("mentions").child(notificationsBody);

  function notifRow(n: Notification): Box {
    // Washed while it is newer than the read mark from before this visit, so
    // what was new stays marked while you read it (the badge clears at once).
    const unread = computed(() => n.event.ts > readBeforeVisit.get());
    const row = new Box()
      .padX(8)
      .padY(6)
      .borderBottom(fg(0.08))
      .flexRow()
      .items("start")
      .gap(8)
      .cursor("pointer")
      .hover(new Style().background(accent(0.05)))
      .bindBackground(computed(() => (unread.get() ? accent(0.1) : transparent())))
      .onClick(() => {
        openThread((n.targetId ? store.knownEvents.get(n.targetId) : null) || n.event);
      });
    row.child(avatar(n.event.author, 24));
    const body = new Box().grow().minW(0);
    const line = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .child(
        new Icon(glyphName(NOTIF_GLYPH[n.kind] ?? "bell"))
          .w(12)
          .h(12)
          .flexNone()
          .foreground(accent(1)),
      )
      .child(
        new Text()
          .style("bold")
          .flexNone()
          .bindText(
            computed(() => store.nameForAuthor(n.event.author) || shortPubkey(n.event.author)),
          ),
      )
      .child(new Text(NOTIF_VERB[n.kind] || "").style("inline").ellipsis().minW(0))
      .child(
        new Text(relTime(n.event.ts, now()))
          .style("inline")
          .opacity(0.5)
          .flexNone()
          .mL(autoLength()),
      );
    body.child(line);
    if (n.event.text)
      body.child(
        new Box()
          .opacity(0.7)
          .preWrap()
          .wordBreak("break-word")
          .child(new Text(snippet(n.event.text)).style("inline")),
      );
    row.child(body);
    return row;
  }

  // ---- Profile: a buddy-info card over the author's own feed ------------------
  const profileHeaderSlot = bindWidget(() => {
    const pk = profilePk.get();
    store.profilesVersion.get();
    store.filtersVersion.get();
    store.rosterVersion.get();
    return pk ? profileHeader(pk) : new Box();
  }).flexNone();
  const profileFeed = computed(() =>
    profilePk.get() ? store.profileFeed(profilePk.get() as string) : [],
  );
  const profileView = viewShell("profile")
    .child(profileHeaderSlot)
    .child(
      new Box()
        .flexNone()
        .padX(8)
        .padY(3)
        .background(accent(0.08))
        .borderBottom(accent(0.2))
        .borderTop(accent(0.2))
        .flexRow()
        .child(new Text("Notes").style("section"))
        .child(
          new Text()
            .style("inline")
            .size(11)
            .opacity(0.6)
            .mL(autoLength())
            .tabularNums()
            .bindText(computed(() => String(profileFeed.get().length))),
        ),
    )
    .child(feedWithEmpty(profileFeed, "No notes from this author in the cache yet."));

  // A profile's name arrives after its notes: follow it into the breadcrumb.
  effect(() => {
    const pk = profilePk.get();
    store.profilesVersion.get();
    if (!pk || nav.view.get() !== "profile") return;
    const name = store.nameForAuthor(pk);
    if (name) nav.retitle(name);
  });

  function profileHeader(pk: string): Box {
    const box = new Box().p(10).flexCol();
    const m = me();
    const isMe = !!(m && m.pubkey === pk);
    const prof = store.profileFor(pk);
    const name = store.nameForAuthor(pk) || shortPubkey(pk);
    box.child(
      new Box()
        .flexRow()
        .gap(10)
        .child(avatar(pk, 56))
        .child(
          new Box()
            .flexCol()
            .minW(0)
            .child(new Text(name).style("bold").size(em(1.15)))
            .child(new Text("@" + shortPubkey(pk)).style("inline").opacity(0.55))
            .child(
              (() => {
                const nip05 = prof?.nip05;
                if (!nip05) return new Box();
                const badge = signal<string>(nip05);
                ownAction(() =>
                  verifyNip05(pk, nip05).then((st: Nip05Status) => {
                    if (!isLive()) return;
                    if (st === "verified") badge.set("✓ " + nip05);
                    else if (st === "failed") badge.set("✗ " + nip05);
                  }),
                );
                return new Text().style("inline").opacity(0.75).size(12).bindText(badge).mT(2);
              })(),
            ),
        ),
    );
    if (prof && prof.bio)
      box.child(
        new Box().mT(8).preWrap().wordBreak("break-word").child(new Text(prof.bio).style("inline")),
      );
    if (prof && Array.isArray(prof.links) && prof.links.length) {
      const links = new Box().flexCol().items("start").gap(2).mT(8);
      for (const url of prof.links) {
        links.child(
          new Box()
            .inlineFlex()
            .items("center")
            .gap(5)
            .maxW("100%")
            .cursor("pointer")
            .foreground(accent(1))
            .hover(new Style().underline())
            .child(new Icon("link").w(14).h(14))
            .child(new Text(linkLabel(url)).style("inline").ellipsis())
            .onClick(() => openExternal(url)),
        );
      }
      box.child(links);
    }
    // Profile accents are local actions, not the window's Enter action.
    const actionsRow = new Box().flexRow().flexWrap("wrap").gap(6).mT(10);
    if (isMe) {
      actionsRow
        .child(
          new Button("Edit Profile…")
            .dialog({ primary: true })
            .defaultButton(false)
            .onClick(() => {
              editProfile();
            }),
        )
        .child(
          new Button("Relays & Media…")
            .dialog()
            .onClick(() => openChirpSettings({ parentWin: cx.window })),
        );
    } else {
      const following = store.followSetHas(pk);
      const muted = store.muteSetHas(pk);
      const blocked = store.blockSetHas(pk);
      actionsRow.child(
        new Button(following ? "Unfollow" : "Follow")
          .dialog({ primary: !following })
          .defaultButton(false)
          .onClick(async () => {
            if (store.followSetHas(pk)) await doUnfollow(pk);
            else await doFollow(pk, name);
          }),
      );
      actionsRow.child(
        new Button("Message").dialog().onClick(() => {
          openMessages(pk);
        }),
      );
      actionsRow.child(
        new Button()
          .look("tool")
          .icon("more-h")
          .tooltip("More")
          .ariaLabel("More")
          .noMenuCaret()
          .menu(
            new Menu().replaceItems([
              addToListMenu(pk, name),
              new Menu().separator(),
              new Menu(muted ? "Unmute" : "Mute").onClick(async () => {
                if (store.muteSetHas(pk)) await doUnmute(pk);
                else await doMute(pk, name);
              }),
              new Menu(blocked ? "Unblock" : "Block").onClick(async () => {
                if (store.blockSetHas(pk)) await doUnblock(pk);
                else await doBlock(pk, name);
              }),
            ]),
          ),
      );
    }
    box.child(actionsRow);
    return box;
  }

  function editProfile(): void {
    const m = me();
    if (!m) return;
    ownAction(() =>
      openEditProfile({
        profile: store.profileFor(m.pubkey),
        parentWin: cx.window,
        onSaved: () => {
          store.touchProfiles();
        },
      }),
    );
  }

  async function openExternal(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) return;
    // The registry's return shape varies per app (sdk/system/apps.js is
    // untyped) — narrow to the "surf" intent methods this call actually uses.
    const surf = (await loadAppModule("surf")) as {
      openUrl?: (url: string) => Promise<void>;
      show?: () => Promise<void>;
    } | null;
    if (surf && surf.openUrl) await surf.openUrl(url);
    else if (surf && surf.show) await surf.show();
  }

  // Add to List ▸ — one checkable row per list, kept current as it opens
  // (lists come from `listsSig`, refreshed on the lists topic).
  function addToListMenu(pk: string, name: string): Menu {
    return liveMenu("Add to List", () => {
      const items: Menu[] = listsSig.get().map((l) => {
        // keepOpen: the check follows the pick in the open menu.
        const item: Menu = new Menu(l.name)
          .indicator("check")
          .checked(l.members.some((mm) => mm.pubkey === pk))
          .keepOpen()
          .onClick(async () => {
            const fresh = (await getLists()).find((x2) => x2.id === l.id);
            const member = !!fresh?.members.some((mm) => mm.pubkey === pk);
            if (member) await removeFromList(l.id, pk);
            else await addToList(l.id, pk, name);
            item.checked(!member);
          });
        return item;
      });
      if (items.length) items.push(new Menu().separator());
      items.push(
        new Menu("New List…").icon("plus").onClick(async () => {
          const listName = await promptDialog("Name the new list:", {
            parent: cx.window,
            title: "New List",
          });
          if (listName == null || !listName.trim()) return;
          const rec = await createList(listName);
          await addToList(rec.id, pk, name);
        }),
      );
      return items;
    }).icon("bulletlist");
  }

  // ---- Thread ---------------------------------------------------------------
  const threadParentSlot = bindWidget(() => {
    const r = threadRoot.get();
    store.profilesVersion.get();
    return r ? new Box().borderBottom(accent(0.35), 2).child(postCard(r)) : new Box();
  }).flexNone();

  const threadView = viewShell("thread").child(
    new Box()
      .grow()
      .minH(0)
      .scrollY()
      .child(threadParentSlot)
      .child(
        each(
          computed(() => {
            const root = threadRoot.get();
            return root ? store.threadReplies(root.id) : [];
          }),
          (ev) => postCard(ev).padL(12),
          new Box().flexCol(),
        ),
      )
      .child(
        new Box()
          .flexRow()
          .justify("center")
          .p(10)
          .child(
            new Button()
              .child(new Icon("message").w(14).h(14))
              .child(new Text("Reply…").style("inline"))
              .inlineFlex()
              .items("center")
              .gap(6)
              .onClick(() => {
                const r = threadRoot.get();
                if (r) return opts.compose({ kind: "reply", target: r });
                return;
              }),
          ),
      ),
  );

  // ---- #tag -----------------------------------------------------------------
  const hashtagView = viewShell("hashtag").child(
    feedWithEmpty(
      computed(() => (hashtagTag.get() ? store.hashtagFeed(hashtagTag.get() as string) : [])),
      "No cached posts with that tag yet.",
    ),
  );

  // ---- Find -----------------------------------------------------------------
  const searchQuery = signal("");
  const searchResults = signal<ChirpEvent[]>([]);
  const searchStatus = signal("");
  const searchStatusShown = signal(false);
  let searchToken = 0;
  const searchInput = new Input()
    .placeholder("Find posts or #tags")
    .maxLen(80)
    .grow()
    .onEnter((v) => {
      ownAction(() => runSearch(v));
    })
    .onInput((v) => {
      searchQuery.set(v);
    });

  async function runSearch(query: string): Promise<void> {
    const q = (query || "").trim();
    const token = ++searchToken;
    const shown = new Set<string>();
    if (!q) {
      searchResults.set([]);
      searchStatusShown.set(false);
      return;
    }
    const local = store.searchLocal(q);
    for (const ev of local) shown.add(ev.id);
    searchResults.set(local);
    searchStatusShown.set(true);
    searchStatus.set(`${String(local.length)} here · asking relays…`);
    const localCount = local.length;
    await netSearch(q, {
      onResult: (ev: ChirpEvent) => {
        if (token !== searchToken) return;
        if (shown.has(ev.id) || store.feedHidden(ev.author)) return;
        shown.add(ev.id);
        searchResults.set([...searchResults.get(), ev]);
      },
    });
    if (token !== searchToken) return;
    const netOnly = shown.size - localCount;
    if (!shown.size) {
      searchStatus.set("Nothing found (relays may not support search).");
    } else if (netOnly > 0) {
      searchStatus.set(
        `${String(shown.size)} found · ${String(localCount)} here, ${String(netOnly)} from relays`,
      );
    } else {
      searchStatus.set(
        `${String(shown.size)} found here (relays had none, or don't support search)`,
      );
    }
  }

  const searchView = viewShell("find")
    .child(
      new Box()
        .flexNone()
        .flexRow()
        .gap(6)
        .padX(8)
        .padY(6)
        .borderBottom(accent(0.2))
        .child(searchInput)
        .child(new Button("Find").onClick(() => runSearch(searchQuery.get()))),
    )
    .child(
      new Box()
        .flexNone()
        .padX(8)
        .padY(3)
        .size(11)
        .opacity(0.6)
        .borderBottom(fg(0.08))
        .bindVisible(searchStatusShown)
        .child(new Text().style("inline").bindText(searchStatus)),
    )
    .child(
      feedWithEmpty(
        computed(() => searchResults.get()),
        emptyPanel(
          "search",
          "Find chirps by word or #tag — this desktop's cache first, then relays.",
        ),
      ),
    );

  // ---- Lists ------------------------------------------------------------------
  async function refreshLists(): Promise<void> {
    const lists = await getLists();
    if (!isLive()) return;
    listsSig.set(lists);
    const id = openListId.get();
    if (id) {
      const l = (await getLists()).find((x) => x.id === id);
      if (!isLive()) return;
      listMeta.set(l || null);
      if (!l) {
        openListId.set(null);
        if (nav.view.get() === "listfeed") nav.back();
      }
    }
  }

  const listsBody = new Box()
    .grow()
    .minH(0)
    .relative()
    .child(
      new Box()
        .grow()
        .minH(0)
        .scrollY()
        .child(
          each(
            computed(() => listsSig.get()),
            listRow,
            new Box().flexCol(),
          ),
        ),
    );
  listsBody.child(
    emptyPanel(
      "bulletlist",
      "No lists yet. A list groups authors into a timeline of their own.",
    ).bindVisible(computed(() => listsSig.get().length === 0)),
  );

  async function newList(): Promise<void> {
    const name = await promptDialog("Name the new list:", {
      parent: cx.window,
      title: "New List",
    });
    if (name == null || !name.trim()) return;
    await createList(name);
  }

  const listsSection = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      new Box()
        .flexNone()
        .padX(8)
        .padY(6)
        .borderBottom(accent(0.2))
        .child(new Button().icon("plus", "New List…").onClick(() => newList())),
    )
    .child(listsBody);

  function listRow(list: AuthorList): Box {
    const n = list.members.length;
    return new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(10)
      .padY(8)
      .borderBottom(fg(0.08))
      .cursor("pointer")
      .hover(new Style().background(accent(0.06)))
      .child(new Icon("bulletlist").w(16).h(16).opacity(0.7))
      .child(new Text(list.name).style("bold"))
      .child(
        new Text(`${String(n)} ${n === 1 ? "member" : "members"}`)
          .style("inline")
          .opacity(0.55)
          .mL(autoLength())
          .tabularNums(),
      )
      .onClick(() => openListFeed(list.id));
  }

  async function openListFeed(id: string): Promise<void> {
    const list = (await getLists()).find((l) => l.id === id);
    if (!list) return;
    openListId.set(id);
    listMeta.set(list);
    nav.drill("listfeed", list.name);
  }

  const listMembersSlot = bindWidget(() => {
    const list = listMeta.get();
    store.profilesVersion.get();
    store.rosterVersion.get();
    const box = new Box()
      .flexWrap("wrap")
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(6)
      .borderBottom(accent(0.2));
    if (!list) return box;
    if (!list.members.length) {
      return box.child(
        new Text("No members yet — add people from their profile's ⋯ menu.")
          .style("inline")
          .opacity(0.55)
          .italic(),
      );
    }
    for (const mm of list.members) {
      const chip = new Box()
        .inlineFlex()
        .items("center")
        .gap(4)
        .padR(4)
        .border(accent(0.35))
        .background(accent(0.08));
      chip
        .child(
          new Box()
            .inlineFlex()
            .items("center")
            .gap(5)
            .cursor("pointer")
            .child(avatar(mm.pubkey, 18))
            .child(
              new Text(
                store.nameForAuthor(mm.pubkey) || mm.screenName || shortPubkey(mm.pubkey),
              ).style("inline"),
            )
            .onClick(() => {
              openProfile(mm.pubkey, mm.screenName || "");
            }),
        )
        .child(
          new Box()
            .inlineFlex()
            .items("center")
            .cursor("pointer")
            .foreground(fg(0.5))
            .hover(new Style().foreground(accent(1)))
            .tooltip("Remove from list")
            .child(new Icon("close").w(12).h(12))
            .onClick(async () => {
              await removeFromList(list.id, mm.pubkey);
            }),
        );
      box.child(chip);
    }
    return box;
  }).flexNone();

  const listFeedView = viewShell("listfeed")
    .child(listMembersSlot)
    .child(
      feedWithEmpty(
        computed(() => store.listFeed(listMembers.get())),
        "No posts from this list's members yet.",
      ),
    );

  function listMenu(): Menu {
    return new Menu().replaceItems([
      new Menu("Rename List…").icon("edit").onClick(async () => {
        const id = openListId.get();
        if (!id) return;
        const list = (await getLists()).find((l) => l.id === id);
        const name = await promptDialog("Rename list:", {
          parent: cx.window,
          title: "Rename List",
          defaultValue: list ? list.name : "",
        });
        if (name != null && name.trim()) {
          await renameList(id, name);
          nav.retitle(name.trim());
        }
      }),
      new Menu("Delete List…").icon("trash").onClick(async () => {
        const id = openListId.get();
        if (!id) return;
        const list = (await getLists()).find((l) => l.id === id);
        const ok = await confirmDialog(
          `Delete the list "${list ? list.name : ""}"? Its members aren't unfollowed — only the list is removed.`,
          { parent: cx.window, title: "Delete List", okLabel: "Delete" },
        );
        if (!ok) return;
        await deleteList(id);
        openListId.set(null);
        nav.back();
      }),
    ]);
  }

  // ---- Messages (NIP-17) --------------------------------------------------------
  const messagesView = viewShell("messages").child(
    new Box()
      .grow()
      .minH(0)
      .scrollY()
      .p(10)
      .flexCol()
      .gap(8)
      .child(
        new Text(
          "Private notes to an npub over Nostr relays (NIP-17). They arrive whenever the other side next looks — for live chat, use Buzz.",
        )
          .size(12)
          .opacity(0.65)
          .lineHeight(1.35),
      )
      .child(
        new Input()
          .flexNone()
          .placeholder("To: npub or hex pubkey…")
          .bindValue(dmPeer)
          .onInput((v: string) => {
            dmPeer.set(v.trim());
          }),
      )
      .child(
        new TextArea()
          .flexNone()
          .rows(3)
          .placeholder("Write a message…")
          .bindValue(dmDraft)
          .onInput((v: string) => {
            dmDraft.set(v);
          }),
      )
      .child(
        new Box().flexRow().child(
          // An Enter in the recipient field must not send the draft.
          new Button("Send")
            .dialog({ primary: true })
            .defaultButton(false)
            .mL(autoLength())
            .bindEnabled(computed(() => !(!dmPeer.get() || !dmDraft.get().trim())))
            .onClick(async () => {
              const pk = decodeNpubOrHex(dmPeer.get() || "");
              const text = dmDraft.get().trim();
              if (!pk || !text) return;
              try {
                await sendDm(pk, text);
                dmDraft.set("");
                dmVersion.set(dmVersion.get() + 1);
              } catch (e) {
                console.error("[Chirp] DM failed", e);
              }
            }),
        ),
      )
      .child(
        new Box().flexCol().child(
          each(
            dmList,
            (m) =>
              new Box()
                .flexCol()
                .gap(2)
                .padY(5)
                .borderBottom(fg(0.08))
                .child(
                  new Text()
                    .style("inline")
                    .size(11)
                    .opacity(0.6)
                    .text(
                      `${store.nameForAuthor(m.from) || shortPubkey(m.from)} → ${store.nameForAuthor(m.to) || shortPubkey(m.to)} · ${relTime(m.ts, now())}`,
                    ),
                )
                .child(new Text().style("inline").text(m.text)),
            new Box().flexCol(),
          ),
        ),
      ),
  );

  // ---- Bookmarks (NIP-51 kind 10003) ----------------------------------------
  const bookmarksSection = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      feedWithEmpty(
        computed(() => {
          bookmarksVersion.get();
          store.eventsVersion.get();
          const ids = new Set(bookmarkIds.get());
          return [...store.knownEvents.values()]
            .filter((ev) => ids.has(ev.id) && ev.kind === "post")
            .sort((a, b) => b.ts - a.ts);
        }),
        emptyPanel("bookmark", "No bookmarks yet. The bookmark under a chirp saves it here."),
      ),
    );

  // ---- Me: your own card, over your notes, bookmarks and lists ---------------
  type MeSection = "notes" | "bookmarks" | "lists";
  const meSection = signal<MeSection>("notes");
  const myFeed = computed(() => {
    statusVersion.get();
    const m = me();
    return m ? store.profileFeed(m.pubkey) : [];
  });
  function meSectionBox(key: MeSection, content: Box): Box {
    return new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .bindVisible(computed(() => meSection.get() === key))
      .child(content);
  }
  const meView = viewShell("me")
    .child(
      bindWidget(() => {
        statusVersion.get();
        store.profilesVersion.get();
        const m = me();
        return m ? profileHeader(m.pubkey) : new Box();
      }).flexNone(),
    )
    .child(
      new Segmented<MeSection>(
        [
          { value: "notes", label: "Notes", icon: "message" },
          { value: "bookmarks", label: "Bookmarks", icon: "bookmark" },
          { value: "lists", label: "Lists", icon: "bulletlist" },
        ],
        { variant: "subtle", compact: true },
      )
        .bindValue(meSection)
        .onChange((value) => {
          meSection.set(value);
          if (value === "bookmarks") ownAction(refreshBookmarks);
          else if (value === "lists") ownAction(refreshLists);
        }),
    )
    .child(
      new Box()
        .grow()
        .minH(0)
        .relative()
        .child(
          meSectionBox(
            "notes",
            feedWithEmpty(myFeed, emptyPanel("message", "Nothing posted yet. What's happening?")),
          ),
        )
        .child(meSectionBox("bookmarks", bookmarksSection))
        .child(meSectionBox("lists", listsSection)),
    );

  function glyphName(cls: string): string {
    return (cls || "px-message").replace(/^px-/, "");
  }

  // ---- Status bar -----------------------------------------------------------
  const statusText = computed(() => {
    statusVersion.get();
    const state = (networkState.get() as string) || "connecting";
    const n = store.unread();
    return n > 0 ? `${state} · ${String(n)} new in Mentions` : state;
  });
  function bumpStatus(): void {
    statusVersion.set(statusVersion.get() + 1);
  }

  function openNotifications(): void {
    nav.selectTab("mentions");
  }

  function openMessages(pk?: string): void {
    nav.selectTab("messages");
    if (pk) dmPeer.set(pk);
  }

  function openThreadById(id: string): void {
    const ev = store.knownEvents.get(id);
    if (ev) openThread(ev);
  }

  // ---- What each view does when it comes up ---------------------------------
  effect(() => {
    const view = nav.view.get();
    untrack(() => {
      // Leaving a feed marks what it showed as seen.
      if ((FEED_TABS as readonly string[]).includes(lastView) && lastView !== view) {
        const feed = lastView as FeedTab;
        const newest = feedOf[feed]().reduce((max, ev) => Math.max(max, ev.ts), 0);
        if (newest) seenUpTo.set({ ...seenUpTo.get(), [feed]: newest });
      }
      lastView = view;
      if (view === "mentions") markNotificationsRead();
      else if (view === "me") {
        openListId.set(null);
        ownAction(refreshLists);
        ownAction(refreshBookmarks);
      } else if (view === "find") queueMicrotask(() => searchInput.focus());
    });
  });

  // ---- Assemble -------------------------------------------------------------
  cx.action("new-chirp", () => opts.compose({ kind: "new" }), { label: "New Chirp" });
  cx.action(
    "find",
    () => {
      nav.selectTab("find");
    },
    { label: "Find" },
  );
  cx.bindKeys({ n: "new-chirp", "mod+f": "find" });

  // The action: looks like a field, but is a button that opens the New Chirp
  // window (the line itself never takes typing).
  const composeLine = new Button()
    .inlineFlex()
    .items("center")
    .justify("start")
    .gap(6)
    .grow()
    .minW(0)
    .padX(7)
    .padY(4)
    .background(inputColor())
    .border(fg(0.25))
    .foreground(fg(0.5))
    .cursor("text")
    .hover(new Style().border(accent(0.6)).foreground(fg(0.75)))
    .shortcut(cx.shortcut("new-chirp"))
    .tooltip("New Chirp")
    .ariaLabel("New Chirp")
    .child(new Icon("pen-square").w(14).h(14))
    .child(new Text("What's happening?").style("inline"))
    .onClick(() => opts.compose({ kind: "new" }));

  const mentionsBadge = new Badge()
    .background(accent(0.9))
    .foreground(bgWindow())
    .bindText(computed(() => String(store.unread())))
    .bindVisible(computed(() => store.unread() > 0));

  // The Me tab shows your own identicon (your avatar once you set one).
  const meGlyph = bindWidget(() => {
    statusVersion.get();
    store.profilesVersion.get();
    const m = me();
    return m ? avatar(m.pubkey, 16) : new Icon("user").w(16).h(16);
  });

  const tabOptions: SegmentedOption<TabKey>[] = [
    { value: "home", label: "Home", icon: "home" },
    { value: "network", label: "Network", icon: "globe" },
    { value: "mentions", label: "Mentions", icon: "at-sign", trailing: mentionsBadge },
    { value: "messages", label: "Msgs", icon: "mail" },
    { value: "find", label: "Find", icon: "search", iconOnly: true, end: true },
    { value: "me", label: "Me", iconOnly: true, trailing: meGlyph },
  ];
  const tabs = new Segmented<TabKey>(tabOptions, { variant: "strip", compact: true })
    .bindValue(nav.tab)
    .onChange((value) => {
      nav.selectTab(value);
    });

  // Where you are when drilled in: back, then the place.
  const crumb = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(4)
    .padY(1)
    .background(accent(0.08))
    .borderBottom(accent(0.2))
    .bindVisible(computed(() => nav.crumb.get() !== null))
    .child(
      new Button()
        .look("ghost")
        .inlineFlex()
        .items("center")
        .gap(2)
        .padX(4)
        .padY(1)
        .size(12)
        .foreground(accent(1))
        .tooltip("Back")
        .child(new Icon("chevron-left").w(14).h(14))
        .child(
          new Text().style("inline").bindText(computed(() => nav.crumb.get()?.backLabel ?? "")),
        )
        .onClick(() => {
          nav.back();
        }),
    )
    .child(new Text("/").style("inline").opacity(0.4))
    .child(
      new Text()
        .style("inline")
        .weight("bold")
        .size(12)
        .ellipsis()
        .minW(0)
        .bindText(computed(() => nav.crumb.get()?.title ?? "")),
    )
    .child(
      new Box()
        .mL(autoLength())
        .flexNone()
        .child(
          new Button()
            .look("ghost")
            .icon("more-h")
            .tooltip("List options")
            .ariaLabel("List options")
            .noMenuCaret()
            .menu(listMenu())
            .bindVisible(computed(() => nav.view.get() === "listfeed")),
        ),
    );

  const body = new Box()
    .grow()
    .minH(0)
    .relative()
    .child(followingView)
    .child(firehoseView)
    .child(notificationsView)
    .child(messagesView)
    .child(searchView)
    .child(meView)
    .child(listFeedView)
    .child(profileView)
    .child(hashtagView)
    .child(threadView);

  const root = cx.window;
  root.flexCol().fill().background(bgWindow());
  root
    .child(
      new Box().flexNone().flexRow().padX(8).padY(6).borderBottom(accent(0.25)).child(composeLine),
    )
    .child(tabs)
    .child(crumb)
    .child(body)
    .child(new StatusBar().selectable().child(new Text().bindText(statusText)));

  // Tray attention: badge while unread accumulates AND the window isn't the
  // foreground view (index.ts owns tray add/remove; the badge is reactive here).
  effect(() => {
    const n = store.unread();
    const vis = cx.window.isShowing();
    if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { attention: n > 0 && !vis });
  });

  onCleanup(() => {
    live = false;
    searchToken++;
    for (const u of mediaUrls) URL.revokeObjectURL(u);
    mediaUrls.clear();
  });

  return {
    root,
    openNotifications,
    openProfileByPk: (pk: string) => {
      openProfile(pk, "");
    },
    openMessages,
    openThread: openThreadById,
    bumpStatus,
    refreshLists: () => {
      ownAction(refreshLists);
    },
  };
}
