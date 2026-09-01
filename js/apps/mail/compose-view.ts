// Compose-window view — the toolkit chrome for ONE compose window: the To row
// (a label + a recipient-picker button that opens a context menu), the Subject
// input, the body textarea, and the actions row (status text + Discard/Send).
// All send/draft/autosave/recipient logic lives in index.ts (it reads/writes the
// shared js/mail/ services); this file is UI only. Zero app CSS.

import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RInput as Input,
  RTextArea as TextArea,
  RButton as Button,
  RGhostButton as GhostButton,
  Spacer,
  RIcon as Icon,
  rAccent as accent,
  rForeground as fg,
  rInput as bgInput,
  rWindow as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";

export interface ComposeViewOpts {
  onPickRecipient: (bounds: { left: number; bottom: number }) => void;
  onSubjectInput: () => void;
  onBodyInput: () => void;
  onDiscard: () => void;
  onSend: () => void;
}

export interface ComposeViewHandle {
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
  dispose(): void;
}

function fieldLabel(text: string): Label {
  return new Label().text(text).w(64).size(13).color(fg(0.7));
}

function composeView(
  chrome: WindowChrome,
  opts: ComposeViewOpts,
): Omit<ComposeViewHandle, "dispose"> {
  const toLabel = new Label().text("Select recipient…").grow().ellipsis();
  // The recipient picker: a bordered button that opens a context menu anchored
  // at its own click bounds (no held element).
  const toButton = new GhostButton()
    .flexRow()
    .gap(6)
    .grow()
    .minW(0)
    .padX(8)
    .padY(0)
    .h(24)
    .bg(bgInput())
    .border(accent(0.4))
    .textAlign("left")
    .lineHeight("normal")
    .letterSpacing(0.03)
    .color(fg())
    .cursor("pointer")
    .hover((s) => s.bg(accent(0.06)))
    .ariaLabel("Choose recipient")
    .children([toLabel, new Icon("chevron-down").w(14).h(14).opacity(0.7)])
    .onClick((event) => opts.onPickRecipient(event.bounds));

  const subject = new Input()
    .grow()
    .minW(0)
    .ariaLabel("Subject")
    .onInput(() => opts.onSubjectInput());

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
        .children([fieldLabel("To:"), toButton]),
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .children([fieldLabel("Subject:"), subject]),
    ]);

  const body = new TextArea()
    .grow()
    .minH(0)
    .resize("none")
    .p(8)
    .ariaLabel("Message body")
    .onInput(() => opts.onBodyInput());

  const status = new Label().text("").grow().ellipsis().size(12).color(fg(0.6));
  const discardBtn = new Button().text("Discard").onClick(() => opts.onDiscard());
  const sendBtn = new Button().text("Send").onClick(() => opts.onSend());
  const actions = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .p(8)
    .borderTop(accent(0.3))
    .children([status, new Spacer(), discardBtn, sendBtn]);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .children([headers, body, actions]);

  return {
    root,
    setRecipientLabel: (text) => toLabel.text(text),
    getSubject: () => subject.getValue(),
    setSubject: (v) => subject.value(v),
    getBody: () => body.getValue(),
    setBody: (v) => body.value(v),
    setStatus: (text) => status.text(text),
    setSending: (on) => sendBtn.disabled(on),
    focusBody: () => body.focus(),
  };
}

export function buildComposeView(chrome: WindowChrome, opts: ComposeViewOpts): ComposeViewHandle {
  return mountView(chrome, () => composeView(chrome, opts));
}
