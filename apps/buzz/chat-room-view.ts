import { desktopEnvironment, isMobile, isTouch } from "../../sdk/system/environment.ts";
// chat-room-view.ts — a chat-room window (toolkit). Resizable two-pane layout:
// message log + composer on the left, live member list on the right. Topic in
// the header; right-click a member (or a name in the log) for IM / Get Info /
// Invite / Kick. Messages, members, and topic are signals owned by store.ts.

import {
  Menu,
  Box,
  Button,
  Icon,
  SplitView,
  computed,
  each,
  effect,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  warningColor as warning,
  windowColor as bgWindow,
  signal,
  type Signal,
  type Window,
  Style,
  Text,
  Image,
} from "../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import { applyMessageStyle, createComposer, type ComposerFormat } from "./buzz-window.ts";
import {
  clockLabel,
  containsMentionOf,
  DEFAULT_SMILEY_EMOJI,
  messageTokens,
} from "./buzz-model.ts";
import type { BuzzStore, RoomMsg } from "./store.ts";
import { DEFAULT_MESSAGE_COLOR } from "../../sdk/net/chat/message.ts";

export interface RoomViewCallbacks {
  onOpenIm: (pubkey: string) => unknown;
  onOpenGetInfo: (pubkey: string) => unknown;
  onSendInvite: (pubkey: string) => unknown;
  onInspectSignature: (message: RoomMsg, room: string) => unknown;
}

export interface RoomViewOpts {
  store: Pick<BuzzStore, "roomConvo" | "roomSend" | "identiconUri">;
  slug: string;
  cb: RoomViewCallbacks;
}

export interface RoomViewHandle {
  root: Window;
  dispose(): void;
  focusInput(): void;
}

export function buildRoomView(window: Window, opts: RoomViewOpts): RoomViewHandle {
  const { handle: h, dispose } = mountView(window, (cx) => roomView(cx, window, opts));
  return { root: h.root, dispose, focusInput: h.focusInput };
}

interface Internal {
  root: Window;
  focusInput(this: void): void;
}

function roomView(cx: ViewCx, window: Window, opts: RoomViewOpts): Internal {
  void cx;
  const { store, slug, cb } = opts;
  const convo = store.roomConvo(slug);
  // The service's room (set once Buzz has joined it).
  const isOp = (pubkey: string) => convo.room?.isOp(pubkey) ?? false;

  const bold = signal(false);
  const italic = signal(false);
  const underline = signal(false);
  const color = signal(DEFAULT_MESSAGE_COLOR);
  const format = (): ComposerFormat => ({
    bold: bold.get(),
    italic: italic.get(),
    underline: underline.get(),
    color: color.get(),
  });

  function ownRoomOperation<T>(run: () => Promise<T>): Promise<T> {
    const owner = mountedEnvironmentOf(window);
    const completion = run();
    if (owner) owner.retirement.own(completion);
    else
      void completion.then(undefined, (error: unknown) => {
        try {
          console.error("[buzz] room action failed:", error);
        } catch {
          /* diagnostic sink */
        }
      });
    return completion;
  }

  const composer = createComposer({
    onSend: () => {
      void ownRoomOperation(doSend);
    },
    format,
    onColor: (v) => {
      color.set(v);
    },
    mentionCandidates: (frag) => {
      const q = frag.toLowerCase();
      const out = convo.members
        .get()
        .filter((m) => !q || (m.screenName || "").toLowerCase().startsWith(q));
      return out.map((m) => ({ pubkey: m.pubkey, screenName: m.screenName || "" }));
    },
    rows: 2,
  });

  async function doSend(): Promise<void> {
    const text = composer.getText().trim();
    if (!text) return;
    composer.clear();
    // The composer's style rides the signed room line exactly as an IM's does;
    // store.roomSend handles the /me + script transform/alias path.
    await store.roomSend(slug, text, composer.messageStyle());
  }

  function memberMenuItems(pubkey: string, _screenName?: string): Menu[] {
    const id = currentIdentity();
    if (!id) return [];
    const isSelf = pubkey === id.pubkey;
    const canKick = !isSelf && isOp(id.pubkey);
    const items: Menu[] = [
      new Menu("Send IM").onClick(() => cb.onOpenIm(pubkey)),
      new Menu("Get Info").onClick(() => cb.onOpenGetInfo(pubkey)),
    ];
    if (!isSelf)
      items.push(new Menu("Send Chat Invitation").onClick(() => cb.onSendInvite(pubkey)));
    if (canKick) items.push(new Menu("Kick from room").onClick(() => convo.room?.kick(pubkey)));
    return items;
  }

  // ── message log ──────────────────────────────────────────────────────────
  function bodyRun(text: string, selfName: string): Text {
    const span = new Text().style("inline");
    for (const tok of messageTokens(text, selfName)) {
      if (tok.kind === "smiley") {
        span.child(
          new Text(tok.emoji)
            .style("inline")
            .uiFont()
            .size(14)
            .weight(400)
            .italic(false)
            .lineHeight(1)
            .letterSpacing(0),
        );
      } else if (tok.kind === "mention") {
        const m = new Text()
          .style("inline")
          .weight(600)
          .foreground(accent(0.95))
          .text("@" + tok.name);
        if (tok.self) m.background(accent(0.18)).foreground(fg(1)).padX(3).rounded(2);
        span.child(m);
      } else {
        span.child(new Text().style("inline").text(tok.text));
      }
    }
    return span;
  }

  function renderMsg(m: RoomMsg): Box {
    if (m.system) {
      return new Box()
        .m(4)
        .justify("center")
        .flexRow()
        .size(15)
        .italic()
        .foreground(fg(0.5))
        .child(new Text().style("inline").foreground(accent(0.4)).text(" — "))
        .child(new Text().style("inline").text(m.system))
        .child(new Text().style("inline").foreground(accent(0.4)).text(" — "));
    }
    const mySelf = currentIdentity()?.screenName ?? "";
    const mentionsMe = !m.fromSelf && containsMentionOf(m.body.text || "", mySelf);
    const row = new Box().marginY(3).flexRow().items("start");
    const content = new Box().grow().minW(0).wrapAnywhere();
    if (mentionsMe) row.background(accent(0.06)).borderLeft(accent(0.8), 2).padL(6).mL(-8);
    if (m.fromPubkey) {
      const avatarPubkey = m.fromPubkey;
      // -0.2 is EM (lineAlign's number overload), not px — see bodyRun above.
      const av = new Image()
        .lazy()
        .fill()
        .pixelated()
        .w(20)
        .h(20)
        .inlineFlex()
        .lineAlign(-0.2)
        .mR(4);
      void ownRoomOperation(() =>
        store.identiconUri(avatarPubkey, 20).then((uri) => {
          if (av.lifecycle !== "disposed") av.source(uri);
        }),
      );
      content.child(av);
    }
    if (m.body.action) {
      content.child(
        new Text()
          .style("inline")
          .italic()
          .foreground(fg(0.8))
          .mR(6)
          .child(bodyRun(`* ${m.screenName || "someone"} ${m.body.text || ""}`, mySelf)),
      );
    } else {
      const who = new Text()
        .style("inline")
        .letterSpacing(0.03)
        .mR(6)
        .foreground(m.fromSelf ? accent(1) : fg(0.85))
        .text((m.screenName || "(unknown)") + ":");
      if (m.fromPubkey) {
        const pk = m.fromPubkey;
        who.onRightClick((e) => {
          openContextMenu(
            e.x,
            e.y,
            new Menu().replaceItems(memberMenuItems(pk, m.screenName)),
            desktopEnvironment(),
          );
        });
      }
      content.child(who);
      content.child(applyMessageStyle(bodyRun(m.body.text || "", mySelf), m.body.style));
    }
    content.child(
      new Text().style("inline").size(12).foreground(fg(0.4)).mL(6).text(clockLabel(m.ts)),
    );
    row.child(content);
    if (m.proof) {
      const signature = new Button()
        .look("tool")
        .icon("lock")
        .tooltip("View Signature")
        .flexNone()
        .mL(6)
        .opacity(0)
        .onClick(() => cb.onInspectSignature(m, slug));
      let hovered = false;
      let focused = false;
      const syncVisibility = () => signature.opacity(hovered || focused ? 1 : 0);
      row.child(signature).onHoverChange((value) => {
        hovered = value;
        syncVisibility();
      });
      signature.onFocusChange((value) => {
        focused = value;
        syncVisibility();
      });
    }
    return row;
  }

  const log = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .padX(10)
    .padY(6)
    .background(bgWindow())
    .size(18)
    .lineHeight(1.45)
    .foreground(fg(0.9))
    .selectable()
    .child(each(convo.messages, renderMsg, new Box().flexCol()));
  effect(() => {
    convo.messages.get();
    setTimeout(() => {
      if (log.lifecycle !== "disposed") log.scrollTo(0, Number.MAX_SAFE_INTEGER);
    }, 0);
  });

  // ── format toolbar ───────────────────────────────────────────────────────
  function toolBtn(glyph: string, sig: Signal<boolean>): Button {
    return new Button()
      .size(13)
      .padX(8)
      .padY(2)
      .minW(22)
      .border(accent(0.3))
      .background(bgButton())
      .foreground(fg(0.8))
      .child(new Icon(glyph))
      .bindBackground(computed(() => (sig.get() ? accent(0.22) : bgButton())))
      .onClick(() => {
        sig.set(!sig.get());
      });
  }

  const smileyBtn = new Button()
    .size(13)
    .padX(4)
    .padY(2)
    .minW(22)
    .border(accent(0.3))
    .background(bgButton())
    .tooltip("Insert emoji")
    .child(
      new Text(DEFAULT_SMILEY_EMOJI)
        .style("inline")
        .uiFont()
        .size(14)
        .lineHeight(1)
        .letterSpacing(0),
    )
    .onClick((e) => {
      composer.openSmileyPicker({ left: e.left, top: e.top, bottom: e.bottom });
    });

  const colorSlot = new Box()
    .inlineFlex()
    .items("center")
    .border(accent(0.3))
    .background(bgButton())
    .padX(2)
    .child(composer.colorInput);

  const toolbar = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(6)
    .padY(4)
    .flexNone()
    .borderTop(accent(0.2))
    .borderBottom(accent(0.2))
    .background(accent(0.04))
    .child(toolBtn("bold-solid", bold))
    .child(toolBtn("italics-solid", italic))
    .child(toolBtn("underline-solid", underline))
    .child(colorSlot)
    .child(smileyBtn);

  const textarea = composer.textarea
    .grow()
    .wFull()
    .resize("none")
    .chatFont()
    .size(13)
    .lineHeight(1.4)
    .padX(6)
    .padY(4)
    .bindWeight(computed(() => (bold.get() ? 700 : 400)))
    .bindItalic(italic)
    .bindUnderline(underline)
    .bindForeground(
      computed(() => (color.get().equals(DEFAULT_MESSAGE_COLOR) ? fg() : color.get())),
    );
  const sendBtn = new Button().text("Send").onClick(() => ownRoomOperation(doSend));
  const inputRow = new Box()
    .flexRow()
    .gap(6)
    .padX(6)
    .padY(4)
    .flexNone()
    .background(accent(0.04))
    .child(textarea)
    .child(sendBtn);

  const mainPane = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .flexCol()
    .child(log)
    .child(toolbar)
    .child(inputRow);

  // ── members pane ─────────────────────────────────────────────────────────
  const mobile = isMobile();
  const touch = isTouch();
  const membersOpen = signal(false);

  function memberRow(m: { pubkey: string; screenName?: string; unproven?: string }): Box {
    const av = new Image().lazy().fill().pixelated().w(16).h(16);
    void ownRoomOperation(() =>
      store.identiconUri(m.pubkey, 16).then((uri) => {
        if (av.lifecycle !== "disposed") av.source(uri);
      }),
    );
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(touch ? 6 : 2)
      .size(13)
      .foreground(fg(0.85))
      .hover(new Style().background(accent(0.1)))
      .child(av.flexNone())
      // minW(0) + ellipsis: a long screen name must clip, not widen the row
      // past the pane and hand the list a horizontal scrollbar.
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .child(new Text().ellipsis().text(m.screenName || "(unknown)"))
          .children(
            m.unproven
              ? [
                  new Text()
                    .size(11)
                    .foreground(warning())
                    .ellipsis()
                    .text(m.unproven)
                    .tooltip(
                      `${m.unproven}. The computer that goes by this name has not proven that it is theirs.`,
                    ),
                ]
              : [],
          ),
      );
    if (touch) row.minH(40);
    if (isOp(m.pubkey)) {
      row.child(new Icon("shield").size(12).foreground(accent(1)).tooltip("Owner/Op"));
    }
    if (touch) {
      row.child(
        new Button()
          .look("ghost")
          .minW(34)
          .h(34)
          .padX(4)
          .flexNone()
          .ariaLabel(`Actions for ${m.screenName || "member"}`)
          .tooltip("Member actions")
          .child(new Icon("more-horizontal").w(16).h(16))
          .onClick((e) => {
            e.consume();
            openContextMenu(
              e.bounds.left,
              e.bounds.bottom,
              new Menu().replaceItems(memberMenuItems(m.pubkey, m.screenName)),
              desktopEnvironment(),
            );
          }),
      );
    }
    row.onRightClick((e) => {
      openContextMenu(
        e.x,
        e.y,
        new Menu().replaceItems(memberMenuItems(m.pubkey, m.screenName)),
        desktopEnvironment(),
      );
    });
    row.onDoubleClick(() => {
      if (m.pubkey !== currentIdentity()?.pubkey) cb.onOpenIm(m.pubkey);
    });
    row.onClick((e) => {
      if ((e.pointerType === "touch" || mobile) && e.clickCount === 1) {
        if (m.pubkey !== currentIdentity()?.pubkey) cb.onOpenIm(m.pubkey);
      }
    });
    return row;
  }

  // No borderLeft here — the SplitView divider already draws the 1px rule;
  // a pane border on top of it renders as a 2px double line.
  const membersPane = new Box()
    .flexCol()
    .minW(0)
    .minH(0)
    .background(accent(0.04))
    .child(
      // grow() so the roster fills the pane's full height — without it the
      // scroll host sizes to its content and the list floats in a short box.
      each(convo.members, memberRow, new Box().flexCol().grow().scrollY().thinScrollbar().minH(0)),
    );

  effect(() => window.title(slug.startsWith("#") ? slug : "#" + slug));

  const root = window;
  if (mobile) {
    const membersBtn = new Button()
      .look("ghost")
      .flexRow()
      .items("center")
      .gap(6)
      .minH(36)
      .padX(8)
      .children([
        new Icon("users").w(14).h(14),
        new Text()
          .style("inline")
          .size(13)
          .bindText(
            computed(() =>
              membersOpen.get()
                ? "Back to Chat"
                : `Members (${String(convo.members.get().length)})`,
            ),
          ),
      ])
      .onClick(() => {
        membersOpen.set(!membersOpen.get());
      });
    const roomBar = new Box()
      .flexRow()
      .items("center")
      .justify("between")
      .padX(8)
      .padY(3)
      .flexNone()
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .children([
        new Text(slug.startsWith("#") ? slug : "#" + slug)
          .style("inline")
          .weight(700)
          .size(14)
          .grow()
          .minW(0)
          .ellipsis(),
        membersBtn,
      ]);
    mainPane.bindVisible(computed(() => !membersOpen.get()));
    membersPane.grow().bindVisible(membersOpen);
    root.flexCol().fill().children([roomBar, mainPane, membersPane]);
  } else {
    const split = new SplitView(mainPane, membersPane, {
      mode: "px",
      fixedPane: "b",
      defaultPx: 140,
      min: 90,
      persistKey: "buzz-room-members",
    });
    root.fill().child(split);
  }

  return {
    root,
    focusInput() {
      setTimeout(() => {
        composer.focus();
      }, 80);
    },
  };
}
