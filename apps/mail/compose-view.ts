// Compose-window view — the toolkit window for ONE compose window: the To row
// (a label + a recipient-picker button that opens a context menu), the Subject
// input, the body textarea, and the actions row (status text + Discard/Send).
// All send/draft/autosave/recipient logic lives in index.ts (it reads/writes the
// shared sdk/system/mail/internal/ services); this file is UI only. Zero app CSS.

import {
  Box,
  Input,
  TextArea,
  Button,
  Spacer,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
  windowColor as bgWindow,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";

export interface ComposeViewOpts {
  onPickRecipient: (bounds: { left: number; bottom: number }) => unknown;
  onSubjectInput: () => void;
  onBodyInput: () => void;
  onDiscard: () => unknown;
  onSend: () => unknown;
}

export type ComposeViewHandle = MountedView<ComposeViewControls>;

interface ComposeViewControls {
  root: Window;
  setRecipientLabel(text: string): void;
  getSubject(): string;
  setSubject(v: string): void;
  getBody(): string;
  setBody(v: string): void;
  setStatus(text: string): void;
  /** Disable Send while a send is in flight. */
  setSending(on: boolean): void;
  focusBody(): void;
}

function fieldLabel(text: string, compact: boolean): Text {
  return new Text()
    .text(text)
    .w(compact ? 56 : 64)
    .flexNone()
    .size(13)
    .foreground(fg(0.7));
}

function composeView(window: Window, opts: ComposeViewOpts): ComposeViewControls {
  const mobile = isMobile();
  const toLabel = new Text().text("Select recipient…").grow().minW(0).ellipsis();
  // The recipient picker: a bordered button that opens a context menu anchored
  // at its own click bounds (no held element).
  const toButton = new Button()
    .look("ghost")
    .flexRow()
    .gap(6)
    .grow()
    .minW(0)
    .padX(mobile ? 10 : 8)
    .padY(0)
    .h(mobile ? 38 : 24)
    .background(bgInput())
    .border(accent(0.4))
    .textAlign("left")
    .lineHeight("normal")
    .letterSpacing(0.03)
    .foreground(fg())
    .cursor("pointer")
    .hover(new Style().background(accent(0.06)))
    .ariaLabel("Choose recipient")
    .children([toLabel, new Icon("chevron-down").w(14).h(14).opacity(0.7)])
    .onClick((event) => opts.onPickRecipient(event.bounds));

  const subject = new Input()
    .grow()
    .minW(0)
    .ariaLabel("Subject")
    .onInput(() => {
      opts.onSubjectInput();
    });
  if (mobile) subject.minH(38);

  const headers = new Box()
    .flexCol()
    .gap(6)
    .p(8)
    .borderBottom(accent(0.3))
    .children([
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .minW(0)
        .children([fieldLabel("To:", mobile), toButton]),
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .minW(0)
        .children([fieldLabel("Subject:", mobile), subject]),
    ]);

  const body = new TextArea()
    .grow()
    .minH(0)
    .resize("none")
    .p(8)
    .ariaLabel("Message body")
    .onInput(() => {
      opts.onBodyInput();
    });

  const status = new Text().text("").grow().minW(0).ellipsis().size(12).foreground(fg(0.6));
  const discardBtn = new Button().text("Discard").onClick(() => opts.onDiscard());
  const sendBtn = new Button().text("Send").onClick(() => opts.onSend());
  if (mobile) {
    discardBtn.minH(40).padX(14);
    sendBtn.minH(40).padX(16);
  }
  const actions = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .p(8)
    .borderTop(accent(0.3))
    .children([status, new Spacer(), discardBtn, sendBtn]);

  const root = window;
  root.flexCol().fill().background(bgWindow()).foreground(fg()).children([headers, body, actions]);

  return {
    root,
    setRecipientLabel: (text) => toLabel.text(text),
    getSubject: () => subject.getValue(),
    setSubject: (v) => subject.value(v),
    getBody: () => body.getValue(),
    setBody: (v) => body.value(v),
    setStatus: (text) => status.text(text),
    setSending: (on) => sendBtn.enabled(!on),
    focusBody: () => body.focus(),
  };
}

export function buildComposeView(window: Window, opts: ComposeViewOpts): ComposeViewHandle {
  return mountView(window, () => composeView(window, opts));
}
