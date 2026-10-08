import { desktopEnvironment } from "../../sdk/system/environment.ts";
// view.ts — Chirp's toolkit UI. The window window (7-tab strip + statusbar) and
// the whole multi-view body (composer, feeds, profile, thread, hashtag, lists,
// search, relay, notifications) are toolkit widgets driven by the reactive
// store (store.ts). The feed is a signal-backed `each()` list of post-card
// widgets — retention keyed on the (immutable) event objects, so a live prepend
// keeps every existing row's scroll/hover. The only DOM the toolkit can't model
// — the media file <input> and the caret-aware @mention popover — lives in the
// chirp-window.ts driver, reached through a TextArea's `.hostEl()`.

import {
  Menu,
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
  windowColor as bgWindow,
  transparentColor as transparent,
  autoLength,
  percent,
  type MediaPlayer,
  Style,
  Text,
  Image,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import * as tray from "../../sdk/system/tray.ts";
import { alertDialog, confirmDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { now } from "../../sdk/std/time.ts";
import { setLastReadTs } from "./service/store.ts";
import { getMedia, hasMedia, putMedia, type MediaRec } from "./service/store.ts";
import {
  react as netReact,
  post as netPost,
  reply as netReply,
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
import { MAX_MEDIA_BYTES, MediaTooLargeError, mediaKind, prepareMedia } from "./service/media.ts";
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
  MAX_CHARS,
  NOTIF_GLYPH,
  NOTIF_VERB,
  relTime,
  shortPubkey,
  snippet,
} from "./chirp-model.ts";
import {
  attachAutocomplete,
  openEditProfile,
  openFilePicker,
  openChirpSettings,
} from "./chirp-window.ts";
import type { ChirpEvent, ChirpStore, Notification } from "./store.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

const TABS = [
  { value: "following", label: "Following" },
  { value: "firehose", label: "Network" },
  { value: "messages", label: "Messages" },
  { value: "bookmarks", label: "Bookmarks" },
  { value: "lists", label: "Lists" },
  { value: "search", label: "Search" },
  { value: "notifications", label: "Notifications" },
  { value: "profile", label: "Profile" },
];

/** NIP-25 reaction picker contents (+ is the default like). */
const REACTION_EMOJIS = ["+", "❤️", "😂", "🔥", "👍", "🎉"] as const;

// Linkify token regex — a mention/hashtag not preceded by a word char.
const TOKEN_RE = /(^|[^\w])([@#])([A-Za-z0-9_]{1,32})/g;

const TRAY_ID = "chirp";

// A queued composer/reply attachment, mirroring prepareMedia's resolved shape
// (apps/chirp/service/media.ts) plus the local object URL used for the preview.
interface PendingMedia {
  hash: string;
  mime: string;
  w?: number;
  h?: number;
  url: string;
}

export interface ChirpViewOpts {
  store: ChirpStore;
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
  const h = mountView(window, (cx) => chirpView(cx, opts));
  return {
    root: h.root,
    dispose: h.dispose,
    openNotifications: h.openNotifications,
    openProfileByPk: h.openProfileByPk,
    openMessages: h.openMessages,
    openThread: h.openThread,
    bumpStatus: h.bumpStatus,
    refreshLists: h.refreshLists,
  };
}

interface ChirpViewInternal {
  root: Window;
  openNotifications(): void;
  openProfileByPk(pk: string): void;
  openMessages(pk?: string): void;
  openThread(id: string): void;
  bumpStatus(): void;
  refreshLists(): void;
}

function chirpView(cx: ViewCx, opts: ChirpViewOpts): ChirpViewInternal {
  // Chirp's dialogs are all about this window's own timeline/post — sheets.
  // (errors raised from inside another sheet pass that sheet's window instead)
  const store = opts.store;
  const coverSig = computed((): "cover" => "cover");
  const mediaUrls = new Set<string>(); // post <video>/<audio> URLs, revoked on dispose

  // ---- Navigation state -----------------------------------------------------
  const tabSel = signal("following"); // home = Following
  const bodyView = signal("following");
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
  const dmPeer = signal<string | null>(null);
  const dmDraft = signal("");
  const dmVersion = signal(0);
  // The DMs with the peer typed above: re-read (the service answers
  // asynchronously) whenever the peer or the list changes.
  const dmList = signal<DirectMessage[]>([]);
  effect(() => {
    dmVersion.get();
    const pk = decodeNpubOrHex(dmPeer.get() || "");
    directMessages(pk || undefined).then(
      (list) => dmList.set(list),
      () => dmList.set([]),
    );
  });
  const bookmarksVersion = signal(0);
  const bookmarkIds = signal<string[]>([]);

  async function refreshBookmarks(): Promise<void> {
    bookmarkIds.set(await getBookmarks());
    bookmarksVersion.set(bookmarksVersion.get() + 1);
  }
  void refreshBookmarks();

  let returnView = "following";

  function me() {
    return store.me();
  }

  // ---- Small builders -------------------------------------------------------
  function avatar(pk: string, size: number, onClick?: () => void): Image {
    // The default is a deterministic identicon (instant, offline), upgraded to
    // the author's uploaded avatar once their profile carries one. Both async
    // resolutions land in a signal the widget binds — NOT a re-typed
    // `.hostEl()` handout driving `el.src` directly (that shape only compiled
    // because the old handout was `unknown`; `Host` rejects it, correctly —
    // see `.claude/rules/platform-layering.md`).
    const srcSig = signal<string | null>(null);
    const img = new Image()
      .lazy()
      .fill()
      .pixelated()
      .w(size)
      .h(size)
      .flexNone()
      .rounded(999)
      .background(fg(0.08))
      .bindFit(coverSig)
      .bindSource(srcSig);
    let custom = false;
    store.identiconDataUri(pk, size).then((uri) => {
      if (!custom) srcSig.set(uri);
    });
    const stopAvatar = effect(() => {
      store.profilesVersion.get();
      store.customAvatarUrl(pk).then((url) => {
        if (url) {
          custom = true;
          srcSig.set(url);
        }
      });
    });
    onCleanup(stopAvatar);
    if (onClick) img.cursor("pointer").onClick(() => onClick());
    return img;
  }

  // Linkified text → inline spans with clickable mention/hashtag tokens.
  function linkify(str: string): Box {
    const box = new Box().preWrap().wordBreak("break-word");
    if (str) {
      TOKEN_RE.lastIndex = 0;
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = TOKEN_RE.exec(str)) !== null) {
        const pre = m[1];
        const sigil = m[2];
        const word = m[3];
        const start = m.index + pre.length;
        if (start > last) box.child(new Text(str.slice(last, start)).style("inline"));
        if (sigil === "@") {
          const pk = resolveMention(word) || "";
          const span = new Text("@" + word).style("inline").foreground(accent(1));
          if (pk) {
            span
              .cursor("pointer")
              .hover(new Style().underline())
              .onClick(() => openProfile(pk, word));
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
              .onClick(() => openHashtag(tag)),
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
    const slot = new Box().mT(6);
    const media = ev.media;
    if (!media || !media.hash) return slot;
    const kind = mediaKind(media.mime) || "image";
    (async () => {
      let rec = (await hasMedia(media.hash)) ? await getMedia(media.hash) : null;
      if (!rec) rec = (await netRequestMedia(ev.author, media.hash)) as MediaRec | null;
      if (!rec || !rec.blob) return;
      const url = URL.createObjectURL(rec.blob);
      if (kind === "video") {
        slot.child(
          mediaSlot(new VideoPlayer().source(url).maxW(percent(100)).maxH(320).rounded(4)),
        );
        mediaUrls.add(url);
      } else if (kind === "audio") {
        slot.child(mediaSlot(new AudioPlayer().source(url)));
        mediaUrls.add(url);
      } else {
        const img = new Image()
          .lazy()
          .fill()
          .pixelated()
          .source(url)
          .maxW(percent(100))
          .maxH(320)
          .rounded(4)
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
        img.onLoad(reclaim).onError(reclaim);
        slot.child(img);
      }
    })();
    return slot;
  }

  function quoteCard(target: ChirpEvent | undefined): Box {
    const card = new Box().border(fg(0.2)).rounded(4).p(6).mT(4);
    if (!target) return card.opacity(0.5).child(new Text("post unavailable").style("inline"));
    const name = store.nameForAuthor(target.author) || shortPubkey(target.author);
    return card
      .child(
        new Box()
          .flexRow()
          .gap(6)
          .child(avatar(target.author, 24))
          .child(new Text(name).style("bold"))
          .child(new Text("@" + shortPubkey(target.author)).style("inline").opacity(0.55))
          .child(
            new Text(relTime(target.ts, now())).style("inline").opacity(0.55).mL(autoLength()),
          ),
      )
      .child(linkify(target.text || "").mT(2));
  }

  function actionButton(
    glyph: string,
    count: ReadSignal<string>,
    active?: ReadSignal<ReturnType<typeof accent>>,
  ): Box {
    const btn = new Box()
      .inlineFlex()
      .items("center")
      .gap(4)
      .padX(4)
      .padY(2)
      .cursor("pointer")
      .foreground(fg(0.6))
      .hover(new Style().foreground(fg(0.9)))
      .child(new Icon(glyph).w(16).h(16))
      .child(new Text().style("inline").tabularNums().bindText(count));
    if (active) btn.bindForeground(active);
    return btn;
  }

  function postCard(ev: ChirpEvent): Box {
    const card = new Box().p(8).borderBottom(fg(0.1)).flexCol();
    const displayName = store.nameForAuthor(ev.author) || shortPubkey(ev.author);

    if (ev.kind === "repost") {
      card.child(
        new Box()
          .flexRow()
          .gap(4)
          .opacity(0.6)
          .size(em(0.9))
          .child(new Icon("repeat").w(14).h(14))
          .child(new Text(" " + displayName + " reposted").style("inline")),
      );
      if (ev.comment) card.child(new Box().preWrap().child(new Text(ev.comment).style("inline")));
      card.child(quoteCard(store.knownEvents.get(ev.target || "")));
    } else {
      card.child(
        new Box()
          .flexRow()
          .gap(6)
          .child(avatar(ev.author, 36, () => openProfile(ev.author, displayName)))
          .child(
            new Text(displayName)
              .style("bold")
              .cursor("pointer")
              .onClick(() => openProfile(ev.author, displayName)),
          )
          .child(new Text("@" + shortPubkey(ev.author)).style("inline").opacity(0.55))
          .child(new Text(relTime(ev.ts, now())).style("inline").opacity(0.55).mL(autoLength())),
      );
      card.child(linkify(ev.text || "").mT(2));
      if (ev.media) card.child(mediaWidget(ev));
    }

    // Action row engages the ORIGINAL post for a repost card; omit if uncached.
    const target = ev.kind === "repost" ? store.knownEvents.get(ev.target || "") : ev;
    if (!target) return card;
    const id = target.id;
    const likeColor = computed(() => (store.likedByMe(id) ? accent(1) : fg(0.6)));
    const bookmarked = signal(false);
    void getBookmarks().then((ids) => bookmarked.set(ids.includes(id)));
    card.child(
      new Box()
        .flexRow()
        .gap(16)
        .mT(6)
        .child(
          actionButton(
            "message",
            computed(() => String(store.replyCount(id))),
          ).onClick(() => openThread(target)),
        )
        .child(
          actionButton(
            "repeat",
            computed(() => String(store.repostCount(id))),
          ).onClick(() => openRepost(target)),
        )
        .child(
          actionButton(
            "heart",
            computed(() => String(store.likeCount(id))),
            likeColor,
          ).onClick((e) => {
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
          }),
        )
        .child(
          (() => {
            const bmColor = computed(() => (bookmarked.get() ? accent(1) : fg(0.6)));
            return new Box()
              .inlineFlex()
              .items("center")
              .gap(4)
              .padX(4)
              .padY(2)
              .cursor("pointer")
              .bindForeground(bmColor)
              .hover(new Style().foreground(fg(0.9)))
              .child(new Icon("bookmark").w(16).h(16))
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
          })(),
        )
        .child(
          (() => {
            const m = me();
            if (!m || target.author !== m.pubkey) return new Box();
            return new Button("Delete").tint().onClick(async () => {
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
            });
          })(),
        ),
    );
    return card;
  }

  // ---- Feed view shells -----------------------------------------------------
  function feedList(feedSig: ReadSignal<ChirpEvent[]>): Box {
    return new Box()
      .grow()
      .minH(0)
      .scrollY()
      .child(each(feedSig, postCard, new Box().flexCol()));
  }

  function feedWithEmpty(feedSig: ReadSignal<ChirpEvent[]>, emptyText: string): Box {
    const feed = new Box().grow().minH(0).relative().child(feedList(feedSig));
    feed.child(
      new EmptyState(emptyText, { overlay: true }).bindVisible(
        computed(() => feedSig.get().length === 0),
      ),
    );
    return feed;
  }

  function viewShell(key: string): Box {
    return new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .bindVisible(computed(() => bodyView.get() === key));
  }

  // ---- Composer -------------------------------------------------------------
  const composeText = signal("");
  const pendingMedia = signal<PendingMedia | null>(null);

  function autocompleteCandidates(fragment: string): string[] {
    const frag = fragment.toLowerCase();
    const seen = new Set<string>();
    const names: string[] = [];
    const add = (sn: string | undefined) => {
      const s = (sn || "").trim();
      if (s && s.toLowerCase().startsWith(frag) && !seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        names.push(s);
      }
    };
    for (const r of store.getRosterList()) add(r.screenName);
    for (const f of store.getFollowsList()) add(f.screenName);
    return names.slice(0, 6);
  }

  async function attachMediaFromPicker(): Promise<void> {
    openFilePicker("image/*,video/*,audio/*", async (file) => {
      try {
        const prepared = await prepareMedia(file as Blob);
        // The video/audio pass-through branch doesn't carry w/h at all (only
        // the downscaled-image branch does) — narrow per-field via `in`.
        const w = "w" in prepared ? prepared.w : undefined;
        const h = "h" in prepared ? prepared.h : undefined;
        await putMedia(prepared.hash, { blob: prepared.blob, mime: prepared.mime, w, h });
        const prev = pendingMedia.get();
        if (prev && prev.url) URL.revokeObjectURL(prev.url);
        pendingMedia.set({
          hash: prepared.hash,
          mime: prepared.mime,
          w,
          h,
          url: URL.createObjectURL(prepared.blob),
        });
      } catch (e) {
        if (e instanceof MediaTooLargeError) {
          await alertDialog(
            `That file is too large to attach. The limit is ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB.`,
            { parent: cx.window, title: "Attachment too large" },
          );
        } else {
          console.error("[Chirp] media attach failed", e);
          await alertDialog("Sorry, that file couldn't be attached.", {
            parent: cx.window,
            title: "Attach failed",
          });
        }
      }
    });
  }

  function clearAttachment(): void {
    const prev = pendingMedia.get();
    if (prev && prev.url) URL.revokeObjectURL(prev.url);
    pendingMedia.set(null);
  }

  function mediaPreviewEl(mime: string, url: string): Box {
    const kind = mediaKind(mime);
    if (kind === "video")
      return mediaSlot(new VideoPlayer().source(url).maxW(120).maxH(120).border(fg(0.2)));
    if (kind === "audio") return mediaSlot(new AudioPlayer().source(url));
    return new Box().child(
      new Image().lazy().fill().pixelated().source(url).maxW(120).maxH(120).border(fg(0.2)),
    );
  }

  function mediaSlot(media: MediaPlayer): Box {
    const slot = new Box().flexCol().gap(4).wFull().maxW(480);
    if (media.mediaType === "audio") media.h(0);
    slot.child(media).child(new MediaControls(media));
    return slot;
  }

  function composer(): Box {
    const ta = new TextArea()
      .maxLen(MAX_CHARS)
      .placeholder("What's happening?")
      .resizable("vertical")
      .minH(56)
      .wFull()
      .onInput((v) => composeText.set(v));
    onCleanup(attachAutocomplete(ta, { getCandidates: autocompleteCandidates }));

    const preview = new Box()
      .relative()
      .mT(4)
      .mB(4)
      .child(
        bindWidget(() => {
          const m = pendingMedia.get();
          return m && m.url ? mediaPreviewEl(m.mime, m.url) : new Box();
        }),
      )
      .child(
        new Box()
          .absolute()
          .top(2)
          .right(2)
          .inlineFlex()
          .items("center")
          .cursor("pointer")
          .foreground(fg(0.6))
          .hover(new Style().foreground(accent(1)))
          .tooltip("Remove attachment")
          .child(new Icon("close").w(14).h(14))
          .onClick(() => clearAttachment()),
      )
      .bindVisible(computed(() => pendingMedia.get() != null));

    const postBtn = new Button("Chirp")
      .bindEnabled(
        computed(() => !(composeText.get().trim().length === 0 && pendingMedia.get() == null)),
      )
      .onClick(async () => {
        const text = composeText.get().trim();
        const media = pendingMedia.get();
        if (!text && !media) return;
        try {
          await netPost(
            text,
            media ? { hash: media.hash, mime: media.mime, w: media.w, h: media.h } : undefined,
          );
          ta.value("");
          composeText.set("");
          clearAttachment();
        } catch (e) {
          console.error("[Chirp] post failed", e);
        }
      });

    const row = new Box()
      .flexRow()
      .justify("between")
      .items("center")
      .mT(4)
      .child(
        new Box()
          .inlineFlex()
          .items("center")
          .gap(6)
          .child(
            new Box()
              .inlineFlex()
              .items("center")
              .cursor("pointer")
              .foreground(fg(0.6))
              .hover(new Style().foreground(accent(1)))
              .tooltip("Attach image, video, or audio")
              .child(new Icon("image").w(18).h(18))
              .onClick(() => attachMediaFromPicker()),
          ),
      )
      .child(
        new Text()
          .style("inline")
          .opacity(0.6)
          .tabularNums()
          .bindText(computed(() => String(MAX_CHARS - composeText.get().length))),
      )
      .child(postBtn);

    return new Box()
      .flexNone()
      .p(8)
      .borderBottom(fg(0.15))
      .flexCol()
      .child(ta)
      .child(preview)
      .child(row);
  }

  // ---- Navigation actions ---------------------------------------------------
  function showTopLevel(key: string): void {
    returnView = key;
    bodyView.set(key);
  }

  function openProfile(pk: string, _name: string): void {
    profilePk.set(pk);
    bodyView.set("profile");
    returnView = "profile";
    if (tabSel.get() !== "profile") {
      applyingTab = true;
      tabSel.set("profile");
      applyingTab = false;
    }
  }

  function openThread(ev: ChirpEvent): void {
    returnView = bodyView.get();
    threadRoot.set(ev);
    bodyView.set("thread");
    replyText.set("");
    if (replyTA) replyTA.value("");
  }

  function openHashtag(tag: string): void {
    returnView = bodyView.get();
    hashtagTag.set(tag);
    bodyView.set("hashtag");
  }

  async function openRepost(ev: ChirpEvent): Promise<void> {
    const comment = await promptDialog("Add a comment (optional) and repost:", {
      parent: cx.window,
      title: "Repost",
      okLabel: "Repost",
      defaultValue: "",
    });
    if (comment === null) return;
    await netRepost(ev.id, ev.author, comment.trim());
  }

  function markNotificationsRead(): void {
    const t = now();
    store.lastReadTs.set(t);
    setLastReadTs(t);
  }

  // A user tab pick (vs. a programmatic highlight from openProfile/openListFeed)
  // is distinguished by this guard — see the tab effect near "Assemble".
  let applyingTab = false;

  // ---- Views ----------------------------------------------------------------
  const firehoseView = viewShell("firehose").child(
    feedWithEmpty(
      computed(() => store.firehose()),
      "Network is a throttled public sample — not your home feed.",
    ),
  );

  const followingView = viewShell("following")
    .child(composer())
    .child(
      feedWithEmpty(
        computed(() => store.following()),
        SUGGESTED_FOLLOWS.length
          ? "No posts from people you follow yet. Try a suggested follow below."
          : "Following is empty — paste an npub on a profile to follow. Network tab samples public notes.",
      ),
    );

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
    new EmptyState("No notifications yet.", { overlay: true }).bindVisible(
      computed(() => store.notifications().length === 0),
    ),
  );
  const notificationsView = viewShell("notifications").child(notificationsBody);

  function notifRow(n: Notification): Box {
    const unread = computed(() => n.event.ts > store.lastReadTs.get());
    const row = new Box()
      .p(8)
      .borderBottom(fg(0.1))
      .flexRow()
      .items("start")
      .gap(8)
      .cursor("pointer")
      .bindBackground(computed(() => (unread.get() ? accent(0.08) : transparent())))
      .onClick(() =>
        openThread((n.targetId ? store.knownEvents.get(n.targetId) : null) || n.event),
      );
    row.child(
      new Box().child(new Icon(glyphName(NOTIF_GLYPH[n.kind])).w(16).h(16).foreground(accent(1))),
    );
    const body = new Box().grow().minW(0);
    const line = new Box()
      .wordBreak("break-word")
      .child(
        new Text(store.nameForAuthor(n.event.author) || shortPubkey(n.event.author)).style("bold"),
      )
      .child(new Text(" " + (NOTIF_VERB[n.kind] || "")).style("inline"))
      .child(new Text(relTime(n.event.ts, now())).style("inline").opacity(0.55).mL(6));
    body.child(line);
    if (n.event.text)
      body.child(
        new Box()
          .opacity(0.7)
          .preWrap()
          .child(new Text(snippet(n.event.text)).style("inline")),
      );
    row.child(body);
    return row;
  }

  // Profile view: reactive header + the author's own feed.
  const profileHeaderSlot = bindWidget(() => {
    const pk = profilePk.get();
    store.profilesVersion.get();
    store.filtersVersion.get();
    store.rosterVersion.get();
    return pk ? profileHeader(pk) : new Box();
  }).flexNone();
  const profileView = viewShell("profile")
    .child(profileHeaderSlot)
    .child(
      feedList(
        computed(() => (profilePk.get() ? store.profileFeed(profilePk.get() as string) : [])),
      ),
    );

  function profileHeader(pk: string): Box {
    const box = new Box().p(10).borderBottom(fg(0.15)).flexCol();
    const m = me();
    const isMe = !!(m && m.pubkey === pk);
    const prof = store.profileFor(pk);
    const name = store.nameForAuthor(pk) || shortPubkey(pk);
    box.child(
      new Box()
        .flexRow()
        .gap(12)
        .child(avatar(pk, 64))
        .child(
          new Box()
            .flexCol()
            .minW(0)
            .child(new Text(name).style("bold").size(em(1.2)))
            .child(new Text("@" + shortPubkey(pk)).style("inline").opacity(0.55))
            .child(
              (() => {
                const nip05 = prof?.nip05;
                if (!nip05) return new Box();
                const badge = signal<string>(nip05);
                void verifyNip05(pk, nip05).then((st: Nip05Status) => {
                  if (st === "verified") badge.set("✓ " + nip05);
                  else if (st === "failed") badge.set("✗ " + nip05);
                });
                return new Text().style("inline").opacity(0.7).size(12).bindText(badge).mT(2);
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
    const actions = new Box().flexRow().flexWrap("wrap").gap(8).mT(10);
    if (isMe) {
      actions.child(
        new Button("Edit Profile").onClick(() =>
          openEditProfile({
            profile: store.profileFor(pk),
            parentWin: cx.window,
            onSaved: () => store.touchProfiles(),
          }),
        ),
      );
      actions.child(
        new Button("Settings…").onClick(() => void openChirpSettings({ parentWin: cx.window })),
      );
    } else {
      const following = store.followSetHas(pk);
      const muted = store.muteSetHas(pk);
      const blocked = store.blockSetHas(pk);
      actions.child(
        new Button(following ? "Unfollow" : "Follow").onClick(async () => {
          if (store.followSetHas(pk)) await doUnfollow(pk);
          else await doFollow(pk, name);
        }),
      );
      actions.child(
        new Button(muted ? "Unmute" : "Mute").onClick(async () => {
          if (store.muteSetHas(pk)) await doUnmute(pk);
          else await doMute(pk, name);
        }),
      );
      actions.child(
        new Button(blocked ? "Unblock" : "Block").onClick(async () => {
          if (store.blockSetHas(pk)) await doUnblock(pk);
          else await doBlock(pk, name);
        }),
      );
      actions.child(new Button("Message").onClick(() => openMessages(pk)));
      actions.child(
        new Button("Add to List").onClick((e) => openAddToListMenu(e.left, e.bottom, pk, name)),
      );
    }
    box.child(actions);
    return box;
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

  async function openAddToListMenu(x: number, y: number, pk: string, name: string): Promise<void> {
    const lists = await getLists();
    const items: Menu[] = lists.map((l) => {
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
    openMenu({ x, y, menu: new Menu().replaceItems(items) }, desktopEnvironment());
  }

  // ---- Thread view ----------------------------------------------------------
  const replyText = signal("");
  let replyTA: TextArea | null = null;
  const threadParentSlot = bindWidget(() => {
    const r = threadRoot.get();
    store.profilesVersion.get();
    return r ? new Box().borderBottom(fg(0.2), 2).child(postCard(r)) : new Box();
  }).flexNone();

  function replyComposer(): Box {
    const ta = new TextArea()
      .maxLen(MAX_CHARS)
      .placeholder("Post your reply")
      .resizable("vertical")
      .minH(48)
      .grow()
      .onInput((v) => replyText.set(v));
    replyTA = ta;
    onCleanup(attachAutocomplete(ta, { getCandidates: autocompleteCandidates }));
    const btn = new Button("Reply")
      .bindEnabled(computed(() => replyText.get().trim().length !== 0))
      .onClick(async () => {
        const root = threadRoot.get();
        const text = replyText.get().trim();
        if (!root || !text) return;
        try {
          await netReply(text, root.id, root.author);
          ta.value("");
          replyText.set("");
        } catch (e) {
          console.error("[Chirp] reply failed", e);
        }
      });
    return new Box().flexNone().p(8).flexRow().gap(6).borderBottom(fg(0.15)).child(ta).child(btn);
  }

  const threadView = viewShell("thread")
    .child(backButton(() => showTopLevel(returnView)))
    .child(threadParentSlot)
    .child(replyComposer())
    .child(
      feedList(computed(() => (threadRoot.get() ? store.threadReplies(threadRoot.get()!.id) : []))),
    );

  // ---- Hashtag view ---------------------------------------------------------
  const hashtagView = viewShell("hashtag")
    .child(backButton(() => showTopLevel(returnView)))
    .child(
      new Box()
        .weight(700)
        .size(em(1.1))
        .padX(10)
        .padT(4)
        .padB(6)
        .borderBottom(fg(0.2), 2)
        .child(new Text().style("inline").bindText(computed(() => "#" + (hashtagTag.get() || "")))),
    )
    .child(
      feedWithEmpty(
        computed(() => (hashtagTag.get() ? store.hashtagFeed(hashtagTag.get() as string) : [])),
        "No cached posts with that tag yet.",
      ),
    );

  // ---- Search view ----------------------------------------------------------
  const searchQuery = signal("");
  const searchResults = signal<ChirpEvent[]>([]);
  const searchStatus = signal("");
  const searchStatusShown = signal(false);
  let searchToken = 0;
  const searchInput = new Input()
    .placeholder("Search posts or #hashtags")
    .maxLen(80)
    .onEnter((v) => runSearch(v))
    .onInput((v) => searchQuery.set(v));

  async function runSearch(query: string): Promise<void> {
    const q = String(query || "").trim();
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
    searchStatus.set("Searching the network…");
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
      searchStatus.set("No matching posts found (local cache; network search may be unsupported).");
    } else if (netOnly > 0) {
      searchStatus.set(`${shown.size} result${shown.size === 1 ? "" : "s"} (local + network)`);
    } else {
      searchStatus.set(
        `${shown.size} local result${shown.size === 1 ? "" : "s"} (network search empty or unsupported)`,
      );
    }
  }

  const searchView = viewShell("search")
    .child(
      new Box()
        .flexNone()
        .flexRow()
        .gap(6)
        .p(8)
        .borderBottom(fg(0.12))
        .child(searchInput.grow())
        .child(
          new Button()
            .icon("search")
            .tooltip("Search")
            .onClick(() => runSearch(searchQuery.get())),
        ),
    )
    .child(
      new Box()
        .flexNone()
        .padX(10)
        .padY(6)
        .opacity(0.6)
        .borderBottom(fg(0.1))
        .bindVisible(searchStatusShown)
        .child(new Text().style("inline").bindText(searchStatus)),
    )
    .child(
      feedWithEmpty(
        computed(() => searchResults.get()),
        "No matching posts found.",
      ),
    );

  // ---- Lists overview -------------------------------------------------------
  async function refreshLists(): Promise<void> {
    listsSig.set(await getLists());
    const id = openListId.get();
    if (id) {
      const l = (await getLists()).find((x) => x.id === id);
      listMeta.set(l || null);
      if (!l) {
        openListId.set(null);
        showTopLevel("lists");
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
    new EmptyState("No lists yet. Create one to group authors into a timeline.", {
      overlay: true,
    }).bindVisible(computed(() => listsSig.get().length === 0)),
  );

  const listsView = viewShell("lists")
    .child(
      new Box()
        .flexNone()
        .p(8)
        .borderBottom(fg(0.12))
        .child(
          new Button().icon("plus", "New List").onClick(async () => {
            const name = await promptDialog("Name the new list:", {
              parent: cx.window,
              title: "New List",
            });
            if (name == null || !name.trim()) return;
            await createList(name);
          }),
        ),
    )
    .child(listsBody);

  function listRow(list: AuthorList): Box {
    const n = list.members.length;
    return new Box()
      .flexRow()
      .items("baseline")
      .gap(8)
      .padX(12)
      .padY(10)
      .borderBottom(fg(0.1))
      .cursor("pointer")
      .hover(new Style().background(fg(0.06)))
      .child(new Text(list.name).style("bold"))
      .child(
        new Text(`${n} ${n === 1 ? "member" : "members"}`)
          .style("inline")
          .opacity(0.55)
          .mL(autoLength())
          .tabularNums(),
      )
      .onClick(() => openListFeed(list.id));
  }

  // ---- List feed ------------------------------------------------------------
  async function openListFeed(id: string): Promise<void> {
    const list = (await getLists()).find((l) => l.id === id);
    if (!list) return;
    openListId.set(id);
    listMeta.set(list);
    returnView = "listfeed";
    bodyView.set("listfeed");
    if (tabSel.get() !== "lists") {
      applyingTab = true;
      tabSel.set("lists");
      applyingTab = false;
    }
  }

  const listMembersSlot = bindWidget(() => {
    const list = listMeta.get();
    store.profilesVersion.get();
    store.rosterVersion.get();
    const box = new Box().flexWrap("wrap").flexRow().gap(6).padX(10).padY(8).borderBottom(fg(0.12));
    if (!list) return box;
    if (!list.members.length) {
      return box.child(
        new Text("No members yet — add people from their profile.")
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
        .padL(2)
        .padR(4)
        .padY(2)
        .border(fg(0.2))
        .rounded(12);
      chip
        .child(
          new Box()
            .inlineFlex()
            .items("center")
            .gap(5)
            .cursor("pointer")
            .child(avatar(mm.pubkey, 20))
            .child(
              new Text(
                store.nameForAuthor(mm.pubkey) || mm.screenName || shortPubkey(mm.pubkey),
              ).style("inline"),
            )
            .onClick(() => openProfile(mm.pubkey, mm.screenName || "")),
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
    .child(backButton(() => showTopLevel("lists")))
    .child(
      new Box()
        .flexNone()
        .flexRow()
        .items("center")
        .gap(8)
        .padX(10)
        .padT(2)
        .padB(6)
        .borderBottom(fg(0.2), 2)
        .child(
          new Text()
            .style("bold")
            .size(em(1.1))
            .bindText(computed(() => listMeta.get()?.name || "")),
        )
        .child(
          new Box()
            .mL("auto")
            .inlineFlex()
            .items("center")
            .cursor("pointer")
            .foreground(fg(0.6))
            .hover(new Style().foreground(accent(1)))
            .tooltip("List options")
            .child(new Icon("more-h").w(18).h(18))
            .onClick((e) => openListMenu(e.left, e.bottom)),
        ),
    )
    .child(listMembersSlot)
    .child(
      feedWithEmpty(
        computed(() => store.listFeed(listMembers.get())),
        "No posts from this list's members yet.",
      ),
    );

  function openListMenu(x: number, y: number): void {
    const id = openListId.get();
    if (!id) return;
    openMenu(
      {
        x,
        y,
        menu: new Menu().replaceItems([
          new Menu("Rename list…").icon("edit").onClick(async () => {
            const list = (await getLists()).find((l) => l.id === id);
            const name = await promptDialog("Rename list:", {
              parent: cx.window,
              title: "Rename List",
              defaultValue: list ? list.name : "",
            });
            if (name != null && name.trim()) await renameList(id, name);
          }),
          new Menu("Delete list").icon("trash").onClick(async () => {
            const list = (await getLists()).find((l) => l.id === id);
            const ok = await confirmDialog(
              `Delete the list "${list ? list.name : ""}"? Its members aren't unfollowed — only the list is removed.`,
              { parent: cx.window, title: "Delete List", okLabel: "Delete" },
            );
            if (!ok) return;
            await deleteList(id);
            openListId.set(null);
            showTopLevel("lists");
          }),
        ]),
      },
      desktopEnvironment(),
    );
  }

  // ---- Messages (NIP-17) view -----------------------------------------------
  const messagesView = viewShell("messages").child(
    new Box()
      .grow()
      .minH(0)
      .scrollY()
      .p(14)
      .flexCol()
      .gap(10)
      .child(new Text().style("bold").text("Messages").size(16))
      .child(
        new Text(
          "Nostr DMs (NIP-17) — async private notes to an npub. For live typing/presence chat, use Buzz instead.",
        )
          .opacity(0.7)
          .lineHeight(1.35),
      )
      .child(
        new Input().placeholder("npub or hex pubkey…").onInput((v: string) => dmPeer.set(v.trim())),
      )
      .child(
        new TextArea()
          .rows(3)
          .placeholder("Write a DM…")
          .onInput((v: string) => dmDraft.set(v)),
      )
      .child(
        new Button("Send DM")
          .bindEnabled(computed(() => !(!dmPeer.get() || !dmDraft.get().trim())))
          .onClick(async () => {
            const raw = dmPeer.get() || "";
            const pk = decodeNpubOrHex(raw);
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
      )
      .child(
        new Box()
          .flexCol()
          .gap(6)
          .child(
            each(
              dmList,
              (m) =>
                new Box()
                  .flexCol()
                  .gap(2)
                  .padY(4)
                  .borderBottom(fg(0.1))
                  .child(
                    new Text()
                      .style("inline")
                      .size(11)
                      .opacity(0.6)
                      .text(
                        `${shortPubkey(m.from)} → ${shortPubkey(m.to)} · ${relTime(m.ts, now())}`,
                      ),
                  )
                  .child(new Text().style("inline").text(m.text)),
              new Box().flexCol(),
            ),
          ),
      ),
  );

  // ---- Bookmarks (NIP-51 kind 10003) ----------------------------------------
  const bookmarksView = viewShell("bookmarks").child(
    feedWithEmpty(
      computed(() => {
        bookmarksVersion.get();
        store.eventsVersion.get();
        const ids = new Set(bookmarkIds.get());
        return [...store.knownEvents.values()]
          .filter((ev) => ids.has(ev.id) && ev.kind === "post")
          .sort((a, b) => b.ts - a.ts);
      }),
      "No bookmarks yet — tap the bookmark icon on a post.",
    ),
  );

  // ---- Shared bits ----------------------------------------------------------
  function backButton(onClick: () => void): Box {
    return new Box()
      .flexNone()
      .inlineFlex()
      .items("center")
      .gap(6)
      .padX(10)
      .padY(6)
      .m(4)
      .border(fg(0.25))
      .cursor("pointer")
      .hover(new Style().background(fg(0.07)))
      .child(new Icon("arrow-left").w(14).h(14))
      .child(new Text("Back").style("inline"))
      .onClick(() => onClick());
  }

  function glyphName(cls: string): string {
    return (cls || "px-message").replace(/^px-/, "");
  }

  // ---- Status bar -----------------------------------------------------------
  const statusText = computed(() => {
    statusVersion.get();
    return "nostr · " + ((networkState.get() as string) || "connecting");
  });
  function bumpStatus(): void {
    statusVersion.set(statusVersion.get() + 1);
  }

  // Tray attention while unread + window not foreground is wired in index.ts's
  // effect over store.unread(); here we just expose openNotifications.
  function openNotifications(): void {
    applyingTab = true;
    tabSel.set("notifications");
    applyingTab = false;
    bodyView.set("notifications");
    returnView = "notifications";
    markNotificationsRead();
  }

  function openMessages(pk?: string): void {
    applyingTab = true;
    tabSel.set("messages");
    applyingTab = false;
    bodyView.set("messages");
    returnView = "messages";
    if (pk) dmPeer.set(pk);
  }

  function openThreadById(id: string): void {
    const ev = store.knownEvents.get(id);
    if (ev) openThread(ev);
  }

  // ---- Tab side-effects -----------------------------------------------------
  // Reacting to tabSel drives which body view shows + per-tab side effects. A
  // programmatic highlight (openProfile/openListFeed set tabSel with
  // applyingTab=true) is skipped so it doesn't clobber the drilled-in target.
  effect(() => {
    const t = tabSel.get();
    if (applyingTab) return;
    bodyView.set(t);
    returnView = t;
    if (t === "profile") {
      const m = me();
      profilePk.set(m ? m.pubkey : null);
    } else if (t === "notifications") {
      markNotificationsRead();
    } else if (t === "lists") {
      openListId.set(null);
      refreshLists();
    } else if (t === "bookmarks") {
      void refreshBookmarks();
    } else if (t === "search") {
      queueMicrotask(() => searchInput.focus());
    }
  });

  // ---- Assemble -------------------------------------------------------------
  const body = new Box()
    .grow()
    .minH(0)
    .relative()
    .child(followingView)
    .child(firehoseView)
    .child(messagesView)
    .child(bookmarksView)
    .child(listsView)
    .child(listFeedView)
    .child(searchView)
    .child(notificationsView)
    .child(profileView)
    .child(hashtagView)
    .child(threadView);

  const root = cx.window;
  root.flexCol().fill().background(bgWindow());
  root
    .child(
      new Segmented(TABS, { variant: "strip" })
        .bindValue(tabSel)
        .onChange((value) => tabSel.set(value)),
    )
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
    for (const u of mediaUrls) URL.revokeObjectURL(u);
    mediaUrls.clear();
    const m = pendingMedia.get();
    if (m && m.url) URL.revokeObjectURL(m.url);
  });

  return {
    root,
    openNotifications,
    openProfileByPk: (pk: string) => openProfile(pk, ""),
    openMessages,
    openThread: openThreadById,
    bumpStatus,
    refreshLists,
  };
}
