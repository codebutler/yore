// buddy-list-view.ts — the Buzz buddy list (toolkit). Self header (identicon +
// name + status select + activity-sharing line), four collapsible groups
// (Online Now / Rooms / Contacts / Offline) rendered from the reactive store,
// and the footer action strip. Right-click a row → context menu; double-click →
// IM window. All state is signals in store.ts; this file is UI only.

import {
  Box,
  Button,
  Dot,
  Icon,
  Img,
  Label,
  Select,
  Span,
  Window,
  accent,
  bgButton,
  computed,
  each,
  fg,
  signal,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { activityProp } from "../../activity.ts";
import { STATUS_LABEL } from "./buzz-model.ts";
import type { BuzzStore, RoomListItem, RosterRec } from "./store.ts";

export interface BuddyListCallbacks {
  onSignOff: () => void;
  onOpenIm: (pubkey: string) => void;
  onOpenRoom: (slug: string) => void;
  onOpenJoinChat: () => void;
  onOpenPrefs: () => void;
  onOpenGetInfo: (pubkey: string) => void;
  onWarn: (pubkey: string) => void;
  onAddBuddy: (pubkey: string, screenName: string) => void;
  onRemoveBuddy: (pubkey: string, screenName: string) => void;
  onBlock: (pubkey: string, screenName: string) => void;
  onAddToAddressBook: (pubkey: string, screenName: string) => void;
  onScriptsMenu: (bounds: { left: number; bottom: number }) => void;
  onSetStatus: (status: string) => void;
  onAwayPicked: () => void;
}

export interface BuddyListOpts {
  store: BuzzStore;
  cb: BuddyListCallbacks;
}

export interface BuddyListHandle {
  root: Window;
  dispose(): void;
  showBanner(text: string, kind?: string): void;
}

const DOT_BG: Record<string, string> = {
  green: accent(0.85),
  yellow: accent(0.45),
  gray: fg(0.25),
};
const DOT_COLOR: Record<string, "green" | "yellow" | "gray"> = {
  available: "green",
  away: "yellow",
  idle: "yellow",
  invisible: "gray",
  offline: "gray",
};

export function buildBuddyListView(chrome: WindowChrome, opts: BuddyListOpts): BuddyListHandle {
  const h = mountView(chrome, (cx) => buddyListView(cx, chrome, opts));
  return { root: h.root, dispose: h.dispose, showBanner: h.showBanner };
}

interface Internal {
  root: Window;
  showBanner(text: string, kind?: string): void;
}

function buddyListView(cx: ViewCx, chrome: WindowChrome, opts: BuddyListOpts): Internal {
  const { store, cb } = opts;
  const selected = signal<string | null>(null);
  const bannerText = signal("");

  // Reactive activity read for the self "Sharing:" line — bumped by index.ts on
  // TOPIC_ACTIVITY via store.identityVersion.
  const sharing = computed(() => {
    store.identityVersion.get();
    const id = store.me();
    const shareActivity = id?.prefs?.shareActivity !== false;
    // activityProp is a js/activity.ts bus property; the untyped js/bus.js
    // property() plumbing makes its .get() implicit-any, so cast to the
    // real shape (setMusic's track / detectGame's return in activity.ts).
    const { music, game } = activityProp.get() as {
      music: { title: string } | null;
      game: { id: string; label: string } | null;
    };
    return {
      music: shareActivity && music?.title ? String(music.title) : "",
      game: shareActivity && game?.label ? String(game.label) : "",
    };
  });

  function avatar(pk: string, size: number): Img {
    const img = new Img().w(size).h(size).flexNone();
    store.identiconUri(pk, size).then((uri) => {
      img.src(uri);
    });
    return img;
  }

  // ── self header ──────────────────────────────────────────────────────────
  const selfName = new Span()
    .size(14)
    .color(fg(0.9))
    .letterSpacing(0.03)
    .bindText(
      computed(() => {
        store.identityVersion.get();
        return store.me()?.screenName || "";
      }),
    );

  const statusSelect = new Select(
    ["available", "away", "idle", "invisible"].map((v) => ({ value: v, label: STATUS_LABEL[v] })),
  )
    .size(12)
    .bg(bgButton())
    .bindValue(store.selfStatus)
    .onChange((v) => {
      if (v === "away") {
        // Reset the dropdown; the away dialog confirms + sets status itself.
        store.selfStatus.set(store.selfStatus.get());
        yore.onAwayPicked();
      } else {
        yore.onSetStatus(v);
      }
    });

  const sharingLine = new Box()
    .flexCol()
    .items("start")
    .gap(2)
    .mT(3)
    .bindVisible(computed(() => !!(sharing.get().music || sharing.get().game)));
  {
    const musicRow = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .color(fg(0.7))
      .bindVisible(computed(() => !!sharing.get().music))
      .child(new Icon("music").size(10).color(accent(0.7)))
      .child(new Span().bindText(computed(() => sharing.get().music)));
    const gameRow = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .color(fg(0.7))
      .bindVisible(computed(() => !!sharing.get().game))
      .child(new Icon("gamepad").size(10).color(accent(0.7)))
      .child(new Span().bindText(computed(() => sharing.get().game)));
    sharingLine.child(musicRow).child(gameRow);
  }

  const selfIcon = new Box();
  {
    const id = store.me();
    if (id) selfIcon.child(avatar(id.signingPubkey, 20));
  }

  const selfHeader = new Box()
    .flexRow()
    .items("start")
    .gap(6)
    .padX(8)
    .padY(6)
    .borderBottom(accent(0.3))
    .bg(accent(0.04))
    .flexNone()
    .child(selfIcon.flexNone())
    .child(
      new Box().flex("1").minW(0).flexCol().child(selfName).child(statusSelect).child(sharingLine),
    );

  // ── row builders ─────────────────────────────────────────────────────────
  function buddyContextItems(target: RosterRec): MenuItem[] {
    const name = target.screenName || "";
    const isBuddy = store.isBuddy(target.pubkey);
    return [
      { label: "Send Instant Message", action: () => yore.onOpenIm(target.pubkey) },
      { label: "Get Info", action: () => yore.onOpenGetInfo(target.pubkey) },
      { label: "Warn", action: () => yore.onWarn(target.pubkey) },
      isBuddy
        ? { label: "Remove Contact", action: () => yore.onRemoveBuddy(target.pubkey, name) }
        : { label: "Add Contact", action: () => yore.onAddBuddy(target.pubkey, name) },
      { label: "Add to Address Book", action: () => yore.onAddToAddressBook(target.pubkey, name) },
      { label: "Block", action: () => yore.onBlock(target.pubkey, name) },
    ];
  }

  function buddyRow(target: RosterRec, greyed = false): Box {
    const isSel = computed(() => selected.get() === target.pubkey);
    const status = target.status || "offline";
    const dotBucket = DOT_COLOR[status] || "gray";
    const nameSpan = new Span().ellipsis().text(target.screenName || "(unknown)");
    const textCol = new Box().flex("1").minW(0).flexCol().lineHeight(1.15).child(nameSpan);
    if (target.nowPlaying) {
      textCol.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .size(11)
          .color(fg(0.55))
          .ellipsis()
          .child(new Icon("music").size(10).color(accent(0.7)))
          .child(new Span().text(target.nowPlaying)),
      );
    }
    if (target.playingGame) {
      textCol.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .size(11)
          .color(fg(0.55))
          .ellipsis()
          .child(new Icon("gamepad").size(10).color(accent(0.7)))
          .child(new Span().text(target.playingGame)),
      );
    }

    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(2)
      .size(14)
      .color(fg(greyed ? 0.6 : 0.85))
      .cursor("var(--cursor-pointer)")
      .hover((s) => s.bg(accent(0.1)))
      .selected(isSel, (s) => s.bg(accent(0.22)).color(fg(1)))
      .child(avatar(target.pubkey, 16))
      .child(new Dot(7).bg(DOT_BG[dotBucket]))
      .child(textCol);
    if (greyed) row.opacity(0.65);

    // Warn badge (async decay level).
    const warn = signal(0);
    store.warnLevelFor(target.pubkey).then((l) => warn.set(l));
    row.child(
      new Label()
        .size(11)
        .bg(accent(0.2))
        .color(fg(0.85))
        .border(accent(0.4))
        .padX(4)
        .letterSpacing(0.05)
        .bindText(computed(() => warn.get() + "%"))
        .bindVisible(computed(() => warn.get() > 0)),
    );

    row.on("dblclick", () => yore.onOpenIm(target.pubkey));
    row.onRightClick((e) => openContextMenu(e.x, e.y, buddyContextItems(target)));
    row.onClick(() => selected.set(target.pubkey));
    return row;
  }

  function roomRow(item: RoomListItem): Box {
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(2)
      .size(14)
      .color(fg(0.85))
      .cursor("var(--cursor-pointer)")
      .hover((s) => s.bg(accent(0.1)))
      .child(new Icon(item.isPrivate ? "lock" : "hash").color(accent(0.8)).w(14))
      .child(new Span().text(item.label))
      .child(
        new Span()
          .size(11)
          .color(fg(0.5))
          .text(item.count ? "(" + item.count + ")" : ""),
      );
    row.on("dblclick", () => yore.onOpenRoom(item.slug));
    return row;
  }

  // ── groups ───────────────────────────────────────────────────────────────
  function group<T>(
    title: string,
    itemsSig: ReadSignal<T[]>,
    render: (t: T) => Box,
    countLabel: (n: number) => string = (n) => (n ? `(${n})` : ""),
  ): Box {
    const collapsed = signal(false);
    const header = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .padX(8)
      .padY(3)
      .size(12)
      .upper()
      .letterSpacing(0.08)
      .color(fg(0.7))
      .bg(accent(0.05))
      .borderBottom(accent(0.2))
      .cursor("var(--cursor-pointer)")
      .onClick(() => collapsed.set(!collapsed.get()))
      .child(
        new Icon("chevron-down").color(accent(0.7)).bindStyle(
          "transform",
          computed(() => (collapsed.get() ? "rotate(-90deg)" : "none")),
        ),
      )
      .child(new Span().text(" " + title + " "))
      .child(
        new Span()
          .size(11)
          .color(fg(0.45))
          .bindText(computed(() => countLabel(itemsSig.get().length))),
      );
    const list = each(itemsSig, render, new Box().flexCol().padY(2)).bindVisible(
      computed(() => !collapsed.get()),
    );
    return new Box()
      .flexCol()
      .bindVisible(computed(() => itemsSig.get().length > 0))
      .child(header)
      .child(list);
  }

  const onlineSig = computed(() => {
    store.rosterVersion.get();
    return store.onlineList();
  });
  const roomsSig = computed(() => {
    store.rosterVersion.get();
    return store.roomsList();
  });
  const savedOnlineSig = computed(() => {
    store.rosterVersion.get();
    store.buddiesVersion.get();
    return store.savedOnline();
  });
  const savedOfflineSig = computed(() => {
    store.rosterVersion.get();
    store.buddiesVersion.get();
    return store.savedOffline();
  });

  const groupsBody = new Box()
    .flex("1")
    .scrollY()
    .cls("yore-scroll-thin")
    .minH(0)
    .child(group("Online Now", onlineSig, (r) => buddyRow(r)))
    .child(
      group(
        "Rooms",
        roomsSig,
        (r) => roomRow(r),
        () => "",
      ),
    )
    .child(group("Contacts", savedOnlineSig, (r) => buddyRow(r)))
    .child(group("Offline", savedOfflineSig, (r) => buddyRow(r, true)));

  // ── banner ────────────────────────────────────────────────────────────────
  const banner = new Box()
    .flexNone()
    .bg(accent(0.06))
    .borderBottom(accent(0.3))
    .padX(8)
    .padY(4)
    .size(12)
    .color(fg(0.7))
    .bindVisible(computed(() => !!bannerText.get()))
    .child(new Span().bindText(bannerText));

  // ── footer ────────────────────────────────────────────────────────────────
  function footBtn(
    icon: string,
    label: string,
    onClick: (b: { left: number; bottom: number }) => void,
  ): Button {
    return new Button()
      .flex("1")
      .padY(3)
      .minW(0)
      .tooltip(label)
      .child(new Icon(icon))
      .onClick((e) => onClick({ left: e.left, bottom: e.bottom }));
  }
  const footer = new Box()
    .flexRow()
    .gap(4)
    .p(6)
    .flexNone()
    .borderTop(accent(0.3))
    .bg(accent(0.04))
    .child(
      footBtn("message", "Send Instant Message", () => {
        const pk = selected.get();
        if (pk) yore.onOpenIm(pk);
      }),
    )
    .child(footBtn("users", "Join a Chat", () => yore.onOpenJoinChat()))
    .child(footBtn("script", "Scripts", (b) => yore.onScriptsMenu(b)))
    .child(footBtn("settings-cog", "Preferences", () => yore.onOpenPrefs()))
    .child(footBtn("logout", "Sign Off", () => yore.onSignOff()));

  const root = new Window(chrome)
    .fill()
    .child(banner)
    .child(selfHeader)
    .child(groupsBody)
    .child(footer);

  void cx;

  return {
    root,
    showBanner(text: string, kind = "info") {
      void kind;
      bannerText.set(text || "");
    },
  };
}
