import { desktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
// chat-room-view.ts — a chat-room window (toolkit). Resizable two-pane layout:
// message log + composer on the left, live member list on the right. Topic in
// the header; right-click a member (or a name in the log) for IM / Get Info /
// Invite / Kick. Messages, members, and topic are signals owned by store.ts.

import {
  Box,
  Button,
  Icon,
  Img,
  Span,
  SplitView,
  computed,
  each,
  effect,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  Color,
  colorPaint,
  windowColor as bgWindow,
  signal,
  type Signal,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { dialogsFor } from "../../../sdk/system/dialog.ts";
import { current as currentIdentity } from "../../../sdk/system/identity.ts";
import { isOwnerOrOpOf, roomTopic, setTopic, kickFromRoom } from "./rooms.ts";
import { createComposer } from "./buzz-window.ts";
import { clockLabel, containsMentionOf, messageTokens } from "./buzz-model.ts";
import type { BuzzStore, RoomMsg } from "./store.ts";
import type { Body } from "../../../sdk/net/chat/internal/protocol.ts";

export interface RoomViewCallbacks {
  onOpenIm: (pubkey: string) => void;
  onOpenGetInfo: (pubkey: string) => void;
  onSendInvite: (pubkey: string) => void;
}

export interface RoomViewOpts {
  store: BuzzStore;
  slug: string;
  cb: RoomViewCallbacks;
}

export interface RoomViewHandle {
  root: Window;
  dispose(): void;
  focusInput(): void;
}

export function buildRoomView(window: Window, opts: RoomViewOpts): RoomViewHandle {
  const h = mountView(window, (cx) => roomView(cx, window, opts));
  return { root: h.root, dispose: h.dispose, focusInput: h.focusInput };
}

interface Internal {
  root: Window;
  focusInput(): void;
}

function roomView(cx: ViewCx, window: Window, opts: RoomViewOpts): Internal {
  // Topic prompt / permission alert belong to this room's window.
  const dlg = dialogsFor(cx.window);
  void cx;
  const { store, slug, cb } = opts;
  const convo = store.roomConvo(slug);

  const bold = signal(false);
  const italic = signal(false);
  const underline = signal(false);
  const color = signal(Color.hex("#000000"));

  function currentStyle(): Body["style"] {
    const s: Body["style"] = {};
    if (bold.get()) s.bold = true;
    if (italic.get()) s.italic = true;
    if (underline.get()) s.underline = true;
    if (!color.get().equals(Color.hex("#000000"))) s.color = color.get().toString();
    return s;
  }

  const composer = createComposer({
    onSend: () => doSend(),
    format: () => ({
      bold: bold.get(),
      italic: italic.get(),
      underline: underline.get(),
      color: color.get(),
    }),
    onColor: (v) => color.set(v),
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
    // sendChatMessage carries the composer's format; store.roomSend handles the
    // /me + script transform/alias path. Style is applied by rooms.js on echo.
    void currentStyle();
    await store.roomSend(slug, text);
  }

  function memberMenuItems(pubkey: string, _screenName?: string): MenuItem[] {
    const id = currentIdentity();
    if (!id) return [];
    const isSelf = pubkey === id.signingPubkey;
    const canKick = !isSelf && isOwnerOrOpOf(slug, id.signingPubkey);
    const items: MenuItem[] = [
      { label: "Send IM", action: () => cb.onOpenIm(pubkey) },
      { label: "Get Info", action: () => cb.onOpenGetInfo(pubkey) },
    ];
    if (!isSelf)
      items.push({ label: "Send Chat Invitation", action: () => cb.onSendInvite(pubkey) });
    if (canKick) items.push({ label: "Kick from room", action: () => kickFromRoom(slug, pubkey) });
    return items;
  }

  // ── message log ──────────────────────────────────────────────────────────
  function bodyRun(text: string, selfName: string): Span {
    const span = new Span();
    for (const tok of messageTokens(text, selfName)) {
      if (tok.kind === "smiley") {
        // lineAlign takes EM for a number (-0.2em ≈ the classic -3px nudge at
        // 13px type) — a bare -3 reads as -3em and drops the glyph a line down.
        span.child(new Img().src(tok.src).w(16).h(16).inlineFlex().lineAlign(-0.2));
      } else if (tok.kind === "mention") {
        const m = new Span()
          .weight(600)
          .color(accent(0.95))
          .text("@" + tok.name);
        if (tok.self) m.bg(accent(0.18)).color(fg(1)).padX(3).rounded(2);
        span.child(m);
      } else {
        span.child(new Span().text(tok.text));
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
        .size(12)
        .italic()
        .color(fg(0.5))
        .child(new Span().color(accent(0.4)).text(" — "))
        .child(new Span().text(m.system))
        .child(new Span().color(accent(0.4)).text(" — "));
    }
    const mySelf = currentIdentity()?.screenName ?? "";
    const mentionsMe = !m.fromSelf && containsMentionOf(m.body.text || "", mySelf);
    const row = new Box().marginY(2).wrapAnywhere();
    if (mentionsMe) row.bg(accent(0.06)).borderLeft(accent(0.8), 2).padL(6).mL(-8);
    if (m.fromPubkey) {
      // -0.2 is EM (lineAlign's number overload), not px — see bodyRun above.
      const av = new Img().w(16).h(16).inlineFlex().lineAlign(-0.2).mR(4);
      store.identiconUri(m.fromPubkey, 16).then((uri) => {
        av.src(uri);
      });
      row.child(av);
    }
    if (m.body.action) {
      row.child(
        new Span()
          .italic()
          .color(fg(0.8))
          .mR(6)
          .child(bodyRun(`* ${m.screenName || "someone"} ${m.body.text || ""}`, mySelf)),
      );
    } else {
      const who = new Span()
        .letterSpacing(0.03)
        .mR(6)
        .color(m.fromSelf ? accent(1) : fg(0.85))
        .text((m.screenName || "(unknown)") + ":");
      if (m.fromPubkey) {
        const pk = m.fromPubkey;
        who.onRightClick((e) => {
          openContextMenu(e.x, e.y, memberMenuItems(pk, m.screenName), desktopEnvironment());
        });
      }
      row.child(who);
      const tx = bodyRun(m.body.text || "", mySelf);
      const st = m.body.style;
      if (st) {
        if (st.bold) tx.weight(700);
        if (st.italic) tx.italic();
        if (st.underline) tx.underline();
        // A peer's colour text: a theme colour paints in this reader's theme;
        // anything unreadable is ignored rather than trusted.
        const color = st.color ? Color.parse(st.color) : null;
        if (color) tx.color(colorPaint(color));
      }
      row.child(tx);
    }
    row.child(new Span().size(11).color(fg(0.4)).mL(6).text(clockLabel(m.ts)));
    return row;
  }

  const log = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .padX(10)
    .padY(6)
    .bg(bgWindow())
    .size(13)
    .lineHeight(1.45)
    .color(fg(0.9))
    .selectable()
    .child(each(convo.messages, renderMsg, new Box().flexCol()));
  effect(() => {
    convo.messages.get();
    setTimeout(() => log.scrollTo(0, Number.MAX_SAFE_INTEGER), 0);
  });

  // ── format toolbar ───────────────────────────────────────────────────────
  function toolBtn(glyph: string, sig: Signal<boolean>): Button {
    return new Button()
      .size(13)
      .padX(8)
      .padY(2)
      .minW(22)
      .border(accent(0.3))
      .bg(bgButton())
      .color(fg(0.8))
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
    .bg(bgButton())
    .tooltip("Insert emoji")
    .child(new Img().src("img/icons/dotto/smiling_face_with_smiling_eyes.svg").w(16).h(16))
    .onClick((e) => composer.openSmileyPicker({ left: e.left, top: e.top, bottom: e.bottom }));

  const colorSlot = new Box()
    .inlineFlex()
    .items("center")
    .border(accent(0.3))
    .bg(bgButton())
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
    .bg(accent(0.04))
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
      computed(() => (color.get().equals(Color.hex("#000000")) ? fg() : colorPaint(color.get()))),
    );
  const sendBtn = new Button().text("Send").onClick(() => void doSend());
  const inputRow = new Box()
    .flexRow()
    .gap(6)
    .padX(6)
    .padY(4)
    .flexNone()
    .bg(accent(0.04))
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
  function memberRow(m: { pubkey: string; screenName?: string }): Box {
    const av = new Img().w(16).h(16);
    store.identiconUri(m.pubkey, 16).then((uri) => {
      av.src(uri);
    });
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(2)
      .size(13)
      .color(fg(0.85))
      .hover((s) => s.bg(accent(0.1)))
      .child(av.flexNone())
      // minW(0) + ellipsis: a long screen name must clip, not widen the row
      // past the pane and hand the list a horizontal scrollbar.
      .child(
        new Span()
          .grow()
          .minW(0)
          .ellipsis()
          .text(m.screenName || "(unknown)"),
      );
    if (isOwnerOrOpOf(slug, m.pubkey)) {
      row.child(new Icon("shield").size(12).color(accent(1)).tooltip("Owner/Op"));
    }
    row.onRightClick((e) => {
      openContextMenu(e.x, e.y, memberMenuItems(m.pubkey, m.screenName), desktopEnvironment());
    });
    row.onDoubleClick(() => {
      if (m.pubkey !== currentIdentity()?.signingPubkey) cb.onOpenIm(m.pubkey);
    });
    return row;
  }

  // No borderLeft here — the SplitView divider already draws the 1px rule;
  // a pane border on top of it renders as a 2px double line.
  const membersPane = new Box()
    .flexCol()
    .minW(0)
    .minH(0)
    .bg(accent(0.04))
    .child(
      new Box()
        .flexRow()
        .flexNone()
        .items("center")
        .justify("between")
        .gap(6)
        .padX(8)
        .padY(3)
        .size(12)
        .uppercase()
        .letterSpacing(0.08)
        .color(fg(0.7))
        .borderBottom(accent(0.2))
        .child(new Span().text("In Room")),
    )
    .child(
      // grow() so the roster fills the pane's full height — without it the
      // scroll host sizes to its content and the list floats in a short box.
      each(convo.members, memberRow, new Box().flexCol().grow().scrollY().thinScrollbar().minH(0)),
    );

  const split = new SplitView(mainPane, membersPane, {
    mode: "px",
    fixedPane: "b",
    defaultPx: 140,
    min: 90,
    persistKey: "buzz-room-members",
  });

  // ── header ───────────────────────────────────────────────────────────────
  const topicBtn = new Button()
    .size(13)
    .padX(8)
    .padY(2)
    .border(accent(0.3))
    .bg(bgButton())
    .color(fg(0.8))
    .text("Topic")
    .onClick(async () => {
      const id = currentIdentity();
      if (!id || !isOwnerOrOpOf(slug, id.signingPubkey)) {
        await dlg.alert("Only the room owner or an op can set the topic.");
        return;
      }
      const cur = roomTopic(slug) || "";
      const next = await dlg.prompt("Set room topic:", {
        title: "Topic",
        defaultValue: cur,
        trim: false,
      });
      if (next !== null) await setTopic(slug, next);
    });

  const head = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .padX(10)
    .padY(6)
    .flexNone()
    .borderBottom(accent(0.3))
    .bg(accent(0.04))
    .child(
      new Span()
        .grow()
        .minW(0)
        .ellipsis()
        .size(13)
        .italic()
        .color(fg(0.55))
        .bindText(computed(() => (convo.topic.get() ? '"' + convo.topic.get() + '"' : ""))),
    )
    .child(topicBtn);

  effect(() => window.title(slug.startsWith("#") ? slug : "#" + slug));

  const root = window;
  root.fill().child(head).child(split);

  return {
    root,
    focusInput() {
      setTimeout(() => composer.focus(), 80);
    },
  };
}
