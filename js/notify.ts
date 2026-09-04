// Shared transient desktop notifications. The complete surface is ordinary
// YoreUI composition; only the final body mount crosses into platform DOM.

import {
  Box,
  Span,
  Bold,
  Button,
  Progress,
  accentColor as accent,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  rgbColor as rgb,
} from "../sdk/gui/toolkit.ts";
import type { Dispose } from "../sdk/gui/widget-kernel.ts";
import { mountWidgetToDocumentBody } from "../sdk/platform/widget-portal.ts";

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
  unmountContainer = mountWidgetToDocumentBody(container);
  return container;
}

function actionRow(actions: NotificationAction[], dismiss: () => void): Box {
  const row = new Box().flexRow().gap(6).justify("end").mT(8);
  for (const action of actions) {
    row.child(
      new Button()
        .text(action.label)
        .padY(2)
        .padX(10)
        .color(fg())
        .bg(bgButton())
        .border(fg(0.35))
        .onClick(() => {
          action.onClick?.();
          dismiss();
          return { type: "consume" };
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
    .shadow(rgb(0, 0, 0, 0.25), 2, 2, 0)
    .mono()
    .size(14)
    .lineHeight(1.35)
    .pointerEvents("auto")
    .cursor("pointer")
    .opacity(0)
    .translate(0, 6)
    .motion(["opacity", "transform"], 150);
  // The native toast title was a block-level div. Keep that geometry here;
  // Bold is inline by default because most app copy composes it into a line.
  if (opts.title) toast.child(new Bold(opts.title).display("block").mB(2).color(accent()));
  const body = new Span().preWrap();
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
