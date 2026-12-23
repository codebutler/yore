// buddy-list-view.ts — the Buzz buddy list (toolkit). Self header (identicon +
// name + status select + activity-sharing line), four collapsible groups
// (Online Now / Rooms / Contacts / Offline) rendered from the reactive store,
// and the footer action strip. Right-click a row → context menu; double-click →
// IM window. All state is signals in store.ts; this file is UI only.

import {
  Box,
  Button,
  Icon,
  Image,
  Select,
  accentColor as accent,
  each,
  foregroundColor as fg,
  warningColor as warning,
  Style,
  Text,
  Badge,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";
import { STATUS_LABEL, meetingText } from "./buzz-model.ts";
import { now } from "../../sdk/std/time.ts";
import type { BuzzStore, RoomListItem, RosterRec } from "./store.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export interface BuddyListCallbacks {
  onSignOff: () => unknown;
  onOpenPrefs: () => unknown;
  onOpenIm: (pubkey: string) => unknown;
  onOpenRoom: (slug: string) => unknown;
  onRoomContext: (slug: string, point: { x: number; y: number }) => unknown;
  onOpenJoinChat: () => unknown;
  onOpenGetInfo: (pubkey: string) => unknown;
  onWarn: (pubkey: string) => unknown;
  onAddBuddy: (pubkey: string, screenName: string) => unknown;
  onRemoveBuddy: (pubkey: string, screenName: string) => unknown;
  onBlock: (pubkey: string, screenName: string) => unknown;
  onAddToAddressBook: (pubkey: string, screenName: string) => unknown;
  onScriptsMenu: (bounds: { left: number; bottom: number }) => unknown;
  onSetStatus: (status: string) => unknown;
  onAwayPicked: () => unknown;
  onMeetingSharingMenu: (point: { x: number; y: number }) => unknown;
  onBuddyContext: (target: RosterRec, point: { x: number; y: number }) => unknown;
}

export interface BuddyListOpts {
  store: Pick<
    BuzzStore,
    | "identityVersion"
    | "rosterVersion"
    | "buddiesVersion"
    | "selfStatus"
    | "shareActivity"
    | "shareMeetings"
    | "me"
    | "identiconUri"
    | "warnLevelFor"
    | "onlineList"
    | "savedOnline"
    | "savedOffline"
    | "roomsList"
  >;
  cb: BuddyListCallbacks;
  readActivity: () => {
    music: { title: string } | null;
    game: { id: string; label: string } | null;
    meeting: { until: number; label: string | null } | null;
  };
}

export interface BuddyListHandle {
  root: Window;
  dispose(): void;
  showBanner(text: string, kind?: string): void;
}

const DOT_BG: Record<string, ReturnType<typeof accent>> = {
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

export function buildBuddyListView(window: Window, opts: BuddyListOpts): BuddyListHandle {
  const { handle: h, dispose } = mountView(window, (cx) => buddyListView(cx, window, opts));
  return { root: h.root, dispose, showBanner: h.showBanner };
}

interface Internal {
  root: Window;
  showBanner(this: void, text: string, kind?: string): void;
}

function buddyListView(cx: ViewCx, window: Window, opts: BuddyListOpts): Internal {
  const { store, cb } = opts;
  const selected = signal<string | null>(null);
  const bannerText = signal("");

  // Reactive activity read for the self "Sharing:" line — bumped by index.ts on
  // TOPIC_ACTIVITY via store.identityVersion.
  const sharing = computed(() => {
    store.identityVersion.get();
    const shareActivity = store.shareActivity();
    // activityProp is a sdk/system/awareness/internal/activity.ts bus property; the untyped sdk/system/bus.js
    // property() plumbing makes its .get() implicit-any, so cast to the
    // real shape (setMusic's track / detectGame's return in activity.ts).
    const { music, game, meeting } = opts.readActivity();
    return {
      music: shareActivity && music?.title ? music.title : "",
      game: shareActivity && game?.label ? game.label : "",
      meeting: meetingText(meeting?.until || 0, meeting?.label, now()),
      meetingShared: store.shareMeetings() && store.selfStatus.get() !== "invisible",
    };
  });

  // Select handlers and eager image/warning loads have no awaiting caller.
  // Capture the window owner before calling user/store code, which can dispose it.
  function runBuddyAction(run: () => unknown): unknown {
    const environment = mountedEnvironmentOf(window);
    const completion = run();
    if (completion instanceof Promise) {
      const pending: Promise<unknown> = completion;
      if (environment) environment.retirement.own(pending);
      else {
        // This branch fully observes failure when no mounted owner is available.
        void pending.catch((error: unknown) => {
          try {
            console.error("[buzz] buddy list action failed:", error);
          } catch {
            /* diagnostic sink */
          }
        });
      }
    }
    return completion;
  }

  function avatar(pk: string, size: number): Image {
    const img = new Image().w(size).h(size).flexNone();
    runBuddyAction(() =>
      store.identiconUri(pk, size).then((uri) => {
        img.source(uri);
      }),
    );
    return img;
  }

  // ── self header ──────────────────────────────────────────────────────────
  const selfName = new Text()
    .style("inline")
    .size(16)
    .weight("bold")
    .foreground(fg(0.95))
    .letterSpacing(0.03)
    .bindText(
      computed(() => {
        store.identityVersion.get();
        return store.me()?.screenName || "";
      }),
    );

  const statusSelect = new Select([
    ...["available", "away", "idle", "invisible"].map((v) => ({
      value: v,
      label: STATUS_LABEL[v] ?? v,
    })),
    { value: "signout", label: "Sign Out" },
  ])
    // A content-width pill under the name rather than a full-width form
    // field; the status dot sits in its left padding (statusPill below).
    .subtleCaret()
    .size(12)
    .rounded(9)
    .background(accent(0.1))
    .border(accent(0.25))
    .padY(1)
    .padL(17)
    .padR(6)
    .gap(4)
    .flexNone()
    .bindValue(store.selfStatus)
    .onChange((v) => {
      if (v === "signout") {
        statusSelect.value(store.selfStatus.get());
        runBuddyAction(() => cb.onSignOff());
      } else if (v === "away") {
        // Reset the dropdown; the away dialog confirms + sets status itself.
        store.selfStatus.set(store.selfStatus.get());
        runBuddyAction(() => cb.onAwayPicked());
      } else {
        runBuddyAction(() => cb.onSetStatus(v));
      }
    });

  const sharingLine = new Box()
    .flexCol()
    .items("start")
    .gap(2)
    .mT(3)
    .bindVisible(
      computed(() => !!(sharing.get().music || sharing.get().game || sharing.get().meeting)),
    );
  {
    const musicRow = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .foreground(fg(0.7))
      .bindVisible(computed(() => !!sharing.get().music))
      .child(new Icon("music").size(10).foreground(accent(0.7)))
      .child(new Text().style("inline").bindText(computed(() => sharing.get().music)));
    const gameRow = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .foreground(fg(0.7))
      .bindVisible(computed(() => !!sharing.get().game))
      .child(new Icon("gamepad").size(10).foreground(accent(0.7)))
      .child(new Text().style("inline").bindText(computed(() => sharing.get().game)));
    const meetingRow = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .foreground(fg(0.7))
      .cursor("pointer")
      .bindVisible(computed(() => !!sharing.get().meeting))
      .bindOpacity(computed(() => (sharing.get().meetingShared ? 1 : 0.5)))
      .child(new Icon("calendar-2").size(10).foreground(accent(0.7)))
      .child(
        new Text()
          .style("inline")
          .bindText(
            computed(
              () => sharing.get().meeting + (sharing.get().meetingShared ? "" : " (not shared)"),
            ),
          ),
      )
      .onClick((e) => cb.onMeetingSharingMenu({ x: e.bounds.left, y: e.bounds.bottom }));
    sharingLine.child(musicRow).child(gameRow).child(meetingRow);
  }

  const statusDot = new Badge()
    .dot(7)
    .bindBackground(
      computed(() => DOT_BG[propertyAt(DOT_COLOR, store.selfStatus.get()) || "gray"] ?? null),
    );
  const statusPill = new Box()
    .relative()
    .alignSelf("start")
    .flexNone()
    .children([statusSelect, statusDot.absolute().left(6).top("50%").mT(-3).noPointer()]);

  // The avatar sits centred beside the name and status lines with room
  // around it, in a thin frame that sets its pale tile off from the header
  // tint. 30px keeps the identicon's 5×5 cells whole pixels.
  const SELF_AVATAR = 30;
  const selfIcon = new Box().w(SELF_AVATAR).h(SELF_AVATAR).outline(accent(0.45), 1, 1);
  {
    const id = store.me();
    if (id) selfIcon.child(avatar(id.pubkey, SELF_AVATAR));
  }

  const selfHeader = new Box()
    .flexRow()
    .items("center")
    .gap(10)
    .padX(10)
    .padY(8)
    .borderBottom(accent(0.3))
    .background(accent(0.04))
    .flexNone()
    .child(selfIcon.flexNone())
    .child(
      new Box()
        .grow()
        .minW(0)
        .flexCol()
        .gap(2)
        .child(selfName)
        .child(statusPill)
        .child(sharingLine),
    );

  // ── row builders ─────────────────────────────────────────────────────────
  function buddyRow(target: RosterRec, greyed = false): Box {
    const isSel = computed(() => selected.get() === target.pubkey);
    const status = target.status || "offline";
    const dotBucket = propertyAt(DOT_COLOR, status) || "gray";
    const nameSpan = new Text()
      .style("inline")
      .ellipsis()
      .text(target.screenName || "(unknown)");
    const textCol = new Box().grow().minW(0).flexCol().lineHeight(1.15).child(nameSpan);
    if (target.nowPlaying) {
      textCol.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .size(11)
          .foreground(fg(0.55))
          .ellipsis()
          .child(new Icon("music").size(10).foreground(accent(0.7)))
          .child(new Text().style("inline").text(target.nowPlaying)),
      );
    }
    if (target.playingGame) {
      textCol.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .size(11)
          .foreground(fg(0.55))
          .ellipsis()
          .child(new Icon("gamepad").size(10).foreground(accent(0.7)))
          .child(new Text().style("inline").text(target.playingGame)),
      );
    }
    if (target.unproven)
      textCol.child(
        new Text()
          .size(11)
          .foreground(warning())
          .ellipsis()
          .text(target.unproven)
          .tooltip("The computer that goes by this name has not proven that it is theirs."),
      );
    const meeting = meetingText(target.meetingUntil || 0, target.meetingLabel, Date.now());
    if (meeting)
      textCol.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(4)
          .size(11)
          .foreground(fg(0.55))
          .ellipsis()
          .child(new Icon("calendar-2").size(10).foreground(accent(0.7)))
          .child(new Text().style("inline").text(meeting)),
      );

    const touch = isTouch();
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(touch ? 6 : 2)
      .size(14)
      .foreground(fg(greyed ? 0.6 : 0.85))
      .cursor("pointer")
      .hover(new Style().background(accent(0.1)))
      .bindSelected(isSel)
      .selectedStyle(new Style().background(accent(0.22)).foreground(fg(1)))
      .child(avatar(target.pubkey, 16))
      .child(new Badge().dot(7).background(DOT_BG[dotBucket] ?? null))
      .child(textCol);
    if (touch) row.minH(42);
    if (greyed) row.opacity(0.65);

    // Warn badge (async decay level).
    const warn = signal(0);
    runBuddyAction(() =>
      store.warnLevelFor(target.pubkey).then((l) => {
        warn.set(l);
      }),
    );
    row.child(
      new Text()
        .size(11)
        .background(accent(0.2))
        .foreground(fg(0.85))
        .border(accent(0.4))
        .padX(4)
        .letterSpacing(0.05)
        .bindText(computed(() => String(warn.get()) + "%"))
        .bindVisible(computed(() => warn.get() > 0)),
    );
    if (touch) {
      row.child(
        new Button()
          .look("ghost")
          .minW(34)
          .h(34)
          .padX(4)
          .flexNone()
          .ariaLabel(`Actions for ${target.screenName || target.pubkey}`)
          .tooltip("More actions")
          .child(new Icon("more-horizontal").w(16).h(16))
          .onClick((e) => {
            e.consume();
            selected.set(target.pubkey);
            return runBuddyAction(() =>
              cb.onBuddyContext(target, { x: e.bounds.left, y: e.bounds.bottom }),
            );
          }),
      );
    }

    row.onDoubleClick(() => cb.onOpenIm(target.pubkey));
    row.onRightClick((e) => {
      return runBuddyAction(() => cb.onBuddyContext(target, { x: e.x, y: e.y }));
    });
    row.onClick((e) => {
      selected.set(target.pubkey);
      if ((e.pointerType === "touch" || isMobile()) && e.clickCount === 1) {
        return runBuddyAction(() => cb.onOpenIm(target.pubkey));
      }
      return undefined;
    });
    return row;
  }

  function roomRow(item: RoomListItem): Box {
    const touch = isTouch();
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(touch ? 6 : 2)
      .size(14)
      .foreground(fg(0.85))
      .cursor("pointer")
      .hover(new Style().background(accent(0.1)))
      .child(new Icon(item.isPrivate ? "lock" : "hash").foreground(accent(0.8)).w(14))
      .child(new Text().style("inline").grow().minW(0).ellipsis().text(item.label))
      .child(
        new Text()
          .style("inline")
          .flexNone()
          .size(11)
          .foreground(fg(0.5))
          .text(item.count ? "(" + String(item.count) + ")" : ""),
      );
    if (touch) {
      row.minH(42).child(
        new Button()
          .look("ghost")
          .minW(34)
          .h(34)
          .padX(4)
          .flexNone()
          .ariaLabel(`Actions for ${item.label}`)
          .tooltip("Room actions")
          .child(new Icon("more-horizontal").w(16).h(16))
          .onClick((e) => {
            e.consume();
            return runBuddyAction(() =>
              cb.onRoomContext(item.slug, { x: e.bounds.left, y: e.bounds.bottom }),
            );
          }),
      );
    }
    row.onDoubleClick(() => cb.onOpenRoom(item.slug));
    row.onRightClick((e) => runBuddyAction(() => cb.onRoomContext(item.slug, { x: e.x, y: e.y })));
    row.onClick((e) => {
      if ((e.pointerType === "touch" || isMobile()) && e.clickCount === 1) {
        return runBuddyAction(() => cb.onOpenRoom(item.slug));
      }
      return undefined;
    });
    return row;
  }

  // ── groups ───────────────────────────────────────────────────────────────
  function group<T>(
    title: string,
    itemsSig: ReadSignal<T[]>,
    render: (t: T) => Box,
    countLabel: (n: number) => string = (n) => (n ? `(${String(n)})` : ""),
  ): Box {
    const collapsed = signal(false);
    const collapseIcon = new Icon("chevron-down").foreground(accent(0.7));
    effect(() => collapseIcon.rotate(collapsed.get() ? -90 : 0));
    const header = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .padX(8)
      .padY(3)
      .size(12)
      .uppercase()
      .letterSpacing(0.08)
      .foreground(fg(0.7))
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .cursor("pointer")
      .onClick(() => {
        collapsed.set(!collapsed.get());
      })
      .child(collapseIcon)
      .child(new Text().style("inline").text(" " + title + " "))
      .child(
        new Text()
          .style("inline")
          .size(11)
          .foreground(fg(0.45))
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
    .grow()
    .scrollY()
    .thinScrollbar()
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
    .background(accent(0.06))
    .borderBottom(accent(0.3))
    .padX(8)
    .padY(4)
    .size(12)
    .foreground(fg(0.7))
    .bindVisible(computed(() => !!bannerText.get()))
    .child(new Text().style("inline").bindText(bannerText));

  // ── footer ────────────────────────────────────────────────────────────────
  function footBtn(
    icon: string,
    label: string,
    onClick: (b: { left: number; bottom: number }) => unknown,
  ): Button {
    return new Button()
      .grow()
      .padY(3)
      .minW(0)
      .tooltip(label)
      .child(new Icon(icon))
      .onClick((e) => onClick({ left: e.bounds.left, bottom: e.bounds.bottom }));
  }
  const footer = new Box()
    .flexRow()
    .gap(4)
    .p(6)
    .flexNone()
    .borderTop(accent(0.3))
    .background(accent(0.04))
    .child(
      footBtn("message", "Send Instant Message", () => {
        const pk = selected.get();
        if (pk) return cb.onOpenIm(pk);
        return;
      }),
    )
    .child(footBtn("users", "Join a Chat", () => cb.onOpenJoinChat()))
    .child(footBtn("script", "Scripts", (b) => cb.onScriptsMenu(b)))
    .child(footBtn("gear", "Preferences", () => cb.onOpenPrefs()));

  const root = window;
  root.fill().child(banner).child(selfHeader).child(groupsBody).child(footer);

  void cx;

  return {
    root,
    showBanner(text: string, kind = "info") {
      void kind;
      bannerText.set(text || "");
    },
  };
}
