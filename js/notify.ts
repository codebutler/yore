// Shared transient desktop notifications. The complete surface is ordinary
// YoreUI composition; only the final body mount crosses into platform DOM.

import {
  Box,
  Span,
  Bold,
  Button,
  Progress,
  accent,
  fg,
  bgButton,
  bgWindow,
} from "../sdk/gui/toolkit.ts";
import { mountToDocumentBody, type Dispose } from "../sdk/platform/dom.ts";

export interface NotificationAction {
  label: string;
  onClick?: () => void;
}

let container: Box | null = null;
let unmountContainer: Dispose | null = null;
let toastCount = 0;

function ensureContainer(): Box {
  if (container) return container;
  container = new Box()
    .fixed()
    .right(12)
    .bottom(44)
    .z(9000)
    .flexCol()
    .gap(8)
    .items("end")
    .pointerEvents("none");
  unmountContainer = mountToDocumentBody(container.__deprecated_el);
  return container;
}

function actionRow(actions: NotificationAction[], dismiss: () => void): Box {
  const row = new Box().flexRow().gap(6).justify("end").mT(8);
  for (const action of actions) {
    row.child(
      new Button(action.label)
        .font("inherit")
        .padY(2)
        .padX(10)
        .color(fg())
        .bg(bgButton())
        .border(fg(0.35))
        .onClick((event) => {
          event.consume();
          action.onClick?.();
          dismiss();
        }),
    );
  }
  return row;
}

function buildToast(opts: { title?: string } = {}): {
  toast: Box;
  body: Span;
  dismiss: () => void;
} {
  const host = ensureContainer();
  const toast = new Box()
    .minW(180)
    .maxW(320)
    .padY(8)
    .padX(12)
    .bg(bgWindow())
    .color(fg())
    .border(fg(0.35))
    .shadow("2px 2px 0 rgb(0 0 0 / 0.25)")
    .font("'VT323', monospace")
    .size(14)
    .lineHeight(1.35)
    .pointerEvents("auto")
    .cursor("pointer")
    .opacity(0)
    .translate(0, 6)
    .transition("opacity, transform", 150);
  if (opts.title) toast.child(new Bold(opts.title).mB(2).color(accent()));
  const body = new Span().whiteSpace("pre-wrap");
  toast.child(body);
  host.child(toast);
  toastCount++;

  let dismissed = false;
  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    toast.opacity(0).translate(0, 6);
    setTimeout(() => {
      toast.dispose();
      toastCount--;
      if (toastCount === 0 && container) {
        unmountContainer?.();
        unmountContainer = null;
        container.dispose();
        container = null;
      }
    }, 200);
  };

  toast.onClick(dismiss);
  requestAnimationFrame(() => toast.opacity(1).translate(0, 0));
  return { toast, body, dismiss };
}

export function notify(
  text: string,
  opts: {
    title?: string;
    timeout?: number;
    actions?: NotificationAction[];
  } = {},
): () => void {
  const timeout = opts.timeout ?? 4500;
  const { toast, body, dismiss } = buildToast(opts);
  body.text(text);
  if (opts.actions?.length) toast.child(actionRow(opts.actions, dismiss));
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

export function notifyProgress(
  text: string,
  opts: {
    title?: string;
    actions?: NotificationAction[];
  } = {},
): {
  update: (progress?: { text?: string; value?: number; max?: number }) => void;
  done: (text?: string) => void;
  dismiss: () => void;
} {
  const { toast, body, dismiss } = buildToast(opts);
  body.text(text);
  const bar = new Progress().wFull().mT(6).h(12).value(null);
  toast.child(bar);
  const actions = opts.actions?.length ? actionRow(opts.actions, dismiss) : null;
  if (actions) toast.child(actions);

  return {
    update(progress = {}) {
      if (progress.text != null) body.text(progress.text);
      if (progress.value == null || !progress.max) bar.value(null);
      else bar.value((progress.value / progress.max) * 100);
    },
    done(finalText) {
      if (finalText != null) body.text(finalText);
      bar.dispose();
      actions?.dispose();
      setTimeout(dismiss, 2000);
    },
    dismiss,
  };
}
