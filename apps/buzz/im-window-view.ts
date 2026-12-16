import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
// im-window-view.ts — a 1:1 IM window (toolkit). Message thread (each() over
// the store's per-conversation signal), typing indicator, a format toolbar
// (bold/italic/underline/colour/smiley), the composer textarea (driven by
// buzz-window.ts), and the action bar (avatar + warn/block/add-contact/get-info
// + send). One window per peer pubkey (mounted instance-keyed by index.ts).

import { each } from "../../sdk/gui/each.ts";
import { computed, effect, signal, type Signal } from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import {
  Box,
  Button,
  Icon,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  transparentColor as transparent,
  windowColor as bgWindow,
  Text,
  Image,
  Style,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { applyMessageStyle, createComposer, type ComposerFormat } from "./buzz-window.ts";
import { receiptGlyph, smileyTokens } from "./buzz-model.ts";
import type { ImMsg, BuzzStore } from "./store.ts";
import { DEFAULT_MESSAGE_COLOR, type MessageBody } from "../../sdk/net/chat/message.ts";

export interface ImViewCallbacks {
  onWarn: (pubkey: string) => unknown;
  onBlock: (pubkey: string) => unknown;
  onGetInfo: (pubkey: string) => unknown;
  onInspectSignature: (message: ImMsg, peer: string) => unknown;
}

export interface ImViewOpts {
  store: Pick<
    BuzzStore,
    | "imConvo"
    | "sendTyping"
    | "sendIm"
    | "identiconUri"
    | "isBuddy"
    | "removeBuddy"
    | "addBuddy"
    | "emitReadReceipts"
  >;
  pubkey: string;
  cb: ImViewCallbacks;
}

export interface ImViewHandle {
  root: Window;
  dispose(): void;
  focusInput(): void;
  markRead(): void;
}

export function buildImView(window: Window, opts: ImViewOpts): ImViewHandle {
  const { handle: h, dispose } = mountView(window, () => imView(window, opts));
  return {
    root: h.root,
    dispose,
    focusInput: h.focusInput,
    markRead: h.markRead,
  };
}

const receiptColor = (state: string | undefined) =>
  state === "read" ? accent(1) : state === "delivered" ? accent(0.7) : fg(0.4);

function bodySpan(body: MessageBody): Text {
  const span = new Text().style("inline");
  for (const tok of smileyTokens(body.text || "")) {
    if (tok.kind === "smiley") {
      // lineAlign's number overload is EM — a bare -3 would sink the smiley a
      // whole line below its text run.
      span.child(
        new Image()
          .lazy()
          .fill()
          .pixelated()
          .source(tok.src)
          .w(16)
          .h(16)
          .inlineFlex()
          .lineAlign(-0.2),
      );
    } else {
      span.child(new Text().style("inline").text(tok.text));
    }
  }
  return applyMessageStyle(span, body.style);
}

interface Internal {
  root: Window;
  focusInput(this: void): void;
  markRead(this: void): void;
}

function imView(window: Window, opts: ImViewOpts): Internal {
  const { store, pubkey, cb } = opts;
  const convo = store.imConvo(pubkey);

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

  function ownImOperation<T>(run: () => Promise<T>): Promise<T> {
    const owner = mountedEnvironmentOf(window);
    const completion = run();
    if (owner) owner.retirement.own(completion);
    else
      void completion.then(undefined, (error: unknown) => {
        try {
          console.error("[buzz] IM action failed:", error);
        } catch {
          /* diagnostic sink */
        }
      });
    return completion;
  }

  const composer = createComposer({
    onSend: () => {
      void ownImOperation(doSend);
    },
    onTyping: () => {
      void ownImOperation(() => store.sendTyping(pubkey));
    },
    format,
    onColor: (v) => {
      color.set(v);
    },
    rows: 3,
  });

  async function doSend(): Promise<void> {
    const text = composer.getText().trim();
    if (!text) return;
    composer.clear();
    await store.sendIm(pubkey, text, composer.messageStyle());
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
        .foreground(fg(0.5))
        .letterSpacing(0.03)
        .child(new Text().style("inline").foreground(accent(0.4)).text(" — "))
        .child(new Text().style("inline").text(m.system))
        .child(new Text().style("inline").foreground(accent(0.4)).text(" — "));
    }
    const fromSelf = m.direction === "out";
    const row = new Box().mT(2).mB(2).wrapAnywhere();
    row.child(
      new Text()
        .style("inline")
        .weight(400)
        .letterSpacing(0.03)
        .mR(6)
        .foreground(fromSelf ? accent(1) : fg(0.85))
        .text(m.screenName + ":"),
    );
    row.child(bodySpan(m.body));
    if (m.proof) {
      row.child(
        new Button()
          .look("tool")
          .icon("lock")
          .tooltip("View Signature")
          .mL(5)
          .onClick(() => cb.onInspectSignature(m, pubkey)),
      );
    }
    if (fromSelf) {
      row.child(new Icon(receiptGlyph(m.state)).size(12).mL(6).foreground(receiptColor(m.state)));
    }
    return row;
  }

  const log = new Box()
    .grow()
    .minH(80)
    .scrollY()
    .padX(10)
    .padY(6)
    .background(bgWindow())
    .size(13)
    .lineHeight(1.45)
    .foreground(fg(0.9))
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
    .foreground(fg(0.55))
    .bindVisible(computed(() => !!convo.typing.get()))
    .child(new Text().style("inline").bindText(computed(() => convo.typing.get() || "")));

  // ── format toolbar ───────────────────────────────────────────────────────
  const formatButtonSize = 30;
  function toolBtn(glyph: string, sig: Signal<boolean>): Button {
    return new Button()
      .flexRow()
      .items("center")
      .justify("center")
      .size(13)
      .padX(0)
      .padY(0)
      .w(formatButtonSize)
      .h(formatButtonSize)
      .minW(formatButtonSize)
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
    .flexRow()
    .items("center")
    .justify("center")
    .size(13)
    .padX(0)
    .padY(0)
    .w(formatButtonSize)
    .h(formatButtonSize)
    .minW(formatButtonSize)
    .border(accent(0.3))
    .background(bgButton())
    .tooltip("Insert emoji")
    .child(
      new Image()
        .lazy()
        .fill()
        .pixelated()
        .source("img/icons/yore/yoremoji/smiling_face_with_smiling_eyes.svg")
        .w(16)
        .h(16),
    )
    .onClick((e) => {
      composer.openSmileyPicker({ left: e.left, top: e.top, bottom: e.bottom });
    });

  const colorSlot = new Box()
    .inlineFlex()
    .items("center")
    .justify("center")
    .w(formatButtonSize)
    .h(formatButtonSize)
    .border(accent(0.3))
    .background(bgButton())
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
      computed(() => (color.get().equals(DEFAULT_MESSAGE_COLOR) ? fg() : color.get())),
    );
  const inputRow = new Box()
    .flexRow()
    .gap(6)
    .padX(6)
    .padY(4)
    .flexNone()
    .background(accent(0.04))
    .child(textarea);

  // ── action bar ───────────────────────────────────────────────────────────
  function actionBtn(
    glyph: string,
    label: string,
    onClick: () => unknown,
    primary = false,
  ): Button {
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
      .background(transparent())
      .hover(new Style().background(accent(0.12)))
      .foreground(primary ? accent() : fg(0.75))
      .tooltip(label)
      .child(new Icon(glyph).size(18))
      .child(new Text().style("inline").text(label))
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
    .border(accent(0.35))
    .background(accent(0.06))
    .p(1);
  {
    const img = new Image().lazy().fill().pixelated().w(44).h(44);
    void ownImOperation(() =>
      store.identiconUri(pubkey, 44).then((uri) => {
        if (img.lifecycle !== "disposed") img.source(uri);
      }),
    );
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
    .background(transparent())
    .hover(new Style().background(accent(0.12)))
    .foreground(fg(0.75))
    .child(
      new Icon("user-plus")
        .size(18)
        .bindName(computed(() => (store.isBuddy(pubkey) ? "user-x" : "user-plus"))),
    )
    .child(
      new Text()
        .style("inline")
        .bindText(computed(() => (store.isBuddy(pubkey) ? "Remove" : "Add"))),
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
    .borderTop(accent(0.3))
    .background(accent(0.06))
    .child(avatar)
    .child(actionBtn("zap", "Warn", () => cb.onWarn(pubkey)))
    .child(actionBtn("cancel", "Block", () => cb.onBlock(pubkey)))
    .child(contactBtn)
    .child(actionBtn("info-box", "Info", () => cb.onGetInfo(pubkey)))
    .child(new Box().grow())
    .child(actionBtn("send", "Send", () => ownImOperation(doSend), true));

  // Keep the window title in sync with the peer's screen name.
  effect(() => window.title(convo.screenName.get()));

  // Fire read receipts whenever the thread changes while the window is visible,
  // and on the initial visible pass.
  effect(() => {
    convo.messages.get();
    if (window.isShowing()) void ownImOperation(() => store.emitReadReceipts(pubkey));
  });

  const root = window;
  root.fill().child(log).child(typing).child(toolbar).child(inputRow).child(actionbar);

  return {
    root,
    focusInput() {
      setTimeout(() => {
        if (composer.textarea.lifecycle !== "disposed") composer.focus();
      }, 80);
    },
    markRead() {
      void ownImOperation(() => store.emitReadReceipts(pubkey));
    },
  };
}
