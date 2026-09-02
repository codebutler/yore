// im-window-view.ts — a 1:1 IM window (toolkit). Message thread (each() over
// the store's per-conversation signal), typing indicator, a format toolbar
// (bold/italic/underline/colour/smiley), the composer textarea (driven by
// buzz-window.ts), and the action bar (avatar + warn/block/add-contact/get-info
// + send). One window per peer pubkey (mounted instance-keyed by index.ts).

import { each } from "../../../sdk/gui/each.ts";
import { computed, effect, signal, type Signal } from "../../../sdk/gui/reactive.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RButton as Button } from "../../../sdk/gui/widgets/button.ts";
import { RIcon as Icon } from "../../../sdk/gui/widgets/icon.ts";
import { RImg as Img } from "../../../sdk/gui/widgets/img.ts";
import { RSpan as Span } from "../../../sdk/gui/widgets/span.ts";
import {
  rAccent,
  rButton,
  rForeground,
  rHex,
  rTransparent,
  rWindow,
} from "../../../sdk/gui/widgets/widget.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { createComposer } from "./buzz-window.ts";
import { receiptGlyph, smileyTokens } from "./buzz-model.ts";
import type { Body, ImMsg, BuzzStore } from "./store.ts";

export interface ImViewCallbacks {
  onWarn: (pubkey: string) => void;
  onBlock: (pubkey: string) => void;
  onGetInfo: (pubkey: string) => void;
}

export interface ImViewOpts {
  store: BuzzStore;
  pubkey: string;
  cb: ImViewCallbacks;
}

export interface ImViewHandle {
  root: Window;
  dispose(): void;
  focusInput(): void;
  markRead(): void;
}

export function buildImView(chrome: WindowChrome, opts: ImViewOpts): ImViewHandle {
  const h = mountView(chrome, () => imView(chrome, opts));
  return { root: h.root, dispose: h.dispose, focusInput: h.focusInput, markRead: h.markRead };
}

const receiptColor = (state: string | undefined) =>
  state === "read" ? rAccent(1) : state === "delivered" ? rAccent(0.7) : rForeground(0.4);

function bodySpan(body: Body): Span {
  const span = new Span();
  for (const tok of smileyTokens(body.text || "")) {
    if (tok.kind === "smiley") {
      // vAlign's number overload is EM — a bare -3 would sink the smiley a
      // whole line below its text run.
      span.child(new Img().src(tok.src).w(16).h(16).inlineFlex().vAlign(-0.2));
    } else {
      span.child(new Span().text(tok.text));
    }
  }
  const st = body.style;
  if (st) {
    if (st.bold) span.weight(700);
    if (st.italic) span.italic();
    if (st.underline) span.underline();
    if (st.color) span.color(rHex(st.color));
  }
  return span;
}

interface Internal {
  root: Window;
  focusInput(): void;
  markRead(): void;
}

function imView(chrome: WindowChrome, opts: ImViewOpts): Internal {
  const { store, pubkey, cb } = opts;
  const convo = store.imConvo(pubkey);

  const bold = signal(false);
  const italic = signal(false);
  const underline = signal(false);
  const color = signal("#000000");

  function currentStyle(): Body["style"] {
    const s: Body["style"] = {};
    if (bold.get()) s.bold = true;
    if (italic.get()) s.italic = true;
    if (underline.get()) s.underline = true;
    if (color.get() && color.get() !== "#000000") s.color = color.get();
    return s;
  }

  const composer = createComposer({
    onSend: () => doSend(),
    onTyping: () => void store.sendTyping(pubkey),
    format: () => ({
      bold: bold.get(),
      italic: italic.get(),
      underline: underline.get(),
      color: color.get(),
    }),
    onColor: (v) => color.set(v),
    rows: 3,
  });

  async function doSend(): Promise<void> {
    const text = composer.getText().trim();
    if (!text) return;
    composer.clear();
    await store.sendIm(pubkey, text, currentStyle());
  }

  // ── message log ────────────────────────────────────────────────────────
  function renderMsg(m: ImMsg): Box {
    if (m.system) {
      return new Box()
        .m(4)
        .justify("center")
        .flexRow()
        .size(12)
        .italic()
        .color(rForeground(0.5))
        .letterSpacing(0.03)
        .child(new Span().color(rAccent(0.4)).text(" — "))
        .child(new Span().text(m.system))
        .child(new Span().color(rAccent(0.4)).text(" — "));
    }
    const fromSelf = m.direction === "out";
    const row = new Box().mT(2).mB(2).wrapAnywhere();
    row.child(
      new Span()
        .weight(400)
        .letterSpacing(0.03)
        .mR(6)
        .color(fromSelf ? rAccent(1) : rForeground(0.85))
        .text(m.screenName + ":"),
    );
    row.child(bodySpan(m.body));
    if (fromSelf) {
      row.child(new Icon(receiptGlyph(m.state)).size(12).mL(6).color(receiptColor(m.state)));
    }
    return row;
  }

  const log = new Box()
    .grow()
    .minH(80)
    .scrollY()
    .padX(10)
    .padY(6)
    .bg(rWindow())
    .size(13)
    .lineHeight(1.45)
    .color(rForeground(0.9))
    .selectable()
    .child(each(convo.messages, renderMsg, new Box().flexCol()));
  effect(() => {
    convo.messages.get();
    setTimeout(() => {
      if (log.lifecycle === "mounted") log.scrollToEnd();
    }, 0);
  });

  const typing = new Box()
    .flexNone()
    .padX(10)
    .padY(2)
    .size(12)
    .italic()
    .color(rForeground(0.55))
    .bindVisible(computed(() => !!convo.typing.get()))
    .child(new Span().bindText(computed(() => convo.typing.get() || "")));

  // ── format toolbar ───────────────────────────────────────────────────────
  function toolBtn(glyph: string, sig: Signal<boolean>): Button {
    return new Button()
      .size(13)
      .padX(8)
      .padY(2)
      .minW(22)
      .border(rAccent(0.3))
      .bg(rButton())
      .color(rForeground(0.8))
      .child(new Icon(glyph))
      .bindBackground(computed(() => (sig.get() ? rAccent(0.22) : rButton())))
      .onClick(() => {
        sig.set(!sig.get());
      });
  }

  const smileyBtn = new Button()
    .size(13)
    .padX(4)
    .padY(2)
    .minW(22)
    .border(rAccent(0.3))
    .bg(rButton())
    .tooltip("Insert emoji")
    .child(new Img().src("img/icons/dotto/smiling_face_with_smiling_eyes.svg").w(16).h(16))
    .onClick((e) => composer.openSmileyPicker({ left: e.left, top: e.top, bottom: e.bottom }));

  const colorSlot = new Box()
    .inlineFlex()
    .items("center")
    .border(rAccent(0.3))
    .bg(rButton())
    .padX(2)
    .child(composer.colorInput);

  const toolbar = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(6)
    .padY(4)
    .flexNone()
    .borderTop(rAccent(0.2))
    .borderBottom(rAccent(0.2))
    .bg(rAccent(0.04))
    .child(toolBtn("bold-solid", bold))
    .child(toolBtn("italics-solid", italic))
    .child(toolBtn("underline-solid", underline))
    .child(colorSlot)
    .child(smileyBtn);

  // ── composer input ───────────────────────────────────────────────────────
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
      computed(() => (color.get() === "#000000" ? rForeground() : rHex(color.get()))),
    );
  const inputRow = new Box()
    .flexRow()
    .gap(6)
    .padX(6)
    .padY(4)
    .flexNone()
    .bg(rAccent(0.04))
    .child(textarea);

  // ── action bar ───────────────────────────────────────────────────────────
  function actionBtn(glyph: string, label: string, onClick: () => void, primary = false): Button {
    return new Button()
      .flexCol()
      .items("center")
      .gap(2)
      .size(11)
      .letterSpacing(0.05)
      .padX(8)
      .padY(4)
      .minW(54)
      .noBorder()
      .bg(rTransparent())
      .color(primary ? rAccent() : rForeground(0.75))
      .tooltip(label)
      .child(new Icon(glyph).size(18))
      .child(new Span().text(label))
      .onClick(onClick);
  }

  const avatar = new Box()
    .flexNone()
    .w(48)
    .h(48)
    .flexRow()
    .items("center")
    .justify("center")
    .mR(6)
    .border(rAccent(0.35))
    .bg(rAccent(0.06))
    .p(1);
  {
    const img = new Img().w(44).h(44);
    store.identiconUri(pubkey, 44).then((uri) => {
      img.src(uri);
    });
    avatar.child(img);
  }

  const contactBtn = new Button()
    .flexCol()
    .items("center")
    .gap(2)
    .size(11)
    .letterSpacing(0.05)
    .padX(8)
    .padY(4)
    .minW(54)
    .noBorder()
    .bg(rTransparent())
    .color(rForeground(0.75))
    .child(
      new Icon("user-plus")
        .size(18)
        .bindName(computed(() => (store.isBuddy(pubkey) ? "user-x" : "user-plus"))),
    )
    .child(
      new Span().bindText(
        computed(() => (store.isBuddy(pubkey) ? "Remove Contact" : "Add Contact")),
      ),
    )
    .onClick(async () => {
      const name = convo.screenName.get();
      if (store.isBuddy(pubkey)) await store.removeBuddy(pubkey);
      else await store.addBuddy(pubkey, name);
    });

  const actionbar = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(8)
    .padY(6)
    .flexNone()
    .borderTop(rAccent(0.3))
    .bg(rAccent(0.06))
    .child(avatar)
    .child(actionBtn("zap", "Warn", () => cb.onWarn(pubkey)))
    .child(actionBtn("cancel", "Block", () => cb.onBlock(pubkey)))
    .child(contactBtn)
    .child(actionBtn("info-box", "Get Info", () => cb.onGetInfo(pubkey)))
    .child(new Box().grow())
    .child(actionBtn("send", "Send", () => void doSend(), true));

  // Keep the window title in sync with the peer's screen name.
  effect(() => chrome.setTitle(convo.screenName.get()));

  // Fire read receipts whenever the thread changes while the window is visible,
  // and on the initial visible pass.
  effect(() => {
    convo.messages.get();
    if (chrome.visible.get()) void store.emitReadReceipts(pubkey);
  });

  const root = new Window(chrome)
    .fill()
    .child(log)
    .child(typing)
    .child(toolbar)
    .child(inputRow)
    .child(actionbar);

  return {
    root,
    focusInput() {
      setTimeout(() => composer.focus(), 80);
    },
    markRead() {
      void store.emitReadReceipts(pubkey);
    },
  };
}
