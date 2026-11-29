// Shared toast composition for public notifications and guest D-Bus notices.
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import {
  Box,
  Button,
  accentColor as accent,
  dangerColor as danger,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  rgbColor as rgb,
  Text,
} from "../../../gui/toolkit.ts";
import type { Dispose } from "../../../gui/widget-kernel.ts";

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
  const mounted = desktopEnvironment().mount(container);
  unmountContainer = mounted.dispose.bind(mounted);
  return container;
}

export function actionRow(
  actions: readonly string[],
  onAction: ((label: string, index: number) => void) | undefined,
  dismiss: (reason: NotificationCloseReason) => void,
): Box {
  const row = new Box().flexRow().gap(6).justify("end").mT(8);
  for (const [index, label] of actions.entries()) {
    row.child(
      new Button()
        .text(label)
        .padY(2)
        .padX(10)
        .foreground(fg())
        .background(bgButton())
        .border(fg(0.35))
        .onClick(() => {
          onAction?.(label, index);
          dismiss(2);
          return { type: "consume" };
        }),
    );
  }
  return row;
}

export type NotificationCloseReason = 1 | 2 | 3;

export function buildToast(
  opts: {
    title?: string;
    tone?: "critical";
    onClose?: (reason: NotificationCloseReason) => void;
    onClick?: () => void;
  } = {},
): {
  toast: Box;
  body: Text;
  dismiss: (reason: NotificationCloseReason) => void;
} {
  const host = ensureContainer();
  const toast = new Box()
    .minW(180)
    .maxW(320)
    .padY(8)
    .padX(12)
    .background(bgWindow())
    .foreground(fg())
    .border(opts.tone === "critical" ? danger() : fg(0.35))
    .shadow(rgb(0, 0, 0, 0.25), 2, 2, 0)
    .uiFont()
    .size(14)
    .lineHeight(1.35)
    .pointerEvents("auto")
    .cursor("pointer")
    .opacity(0)
    .translate(0, 6)
    .motion(["opacity", "transform"], 150);
  // The native toast title was a block-level div. Keep that geometry here;
  // Bold is inline by default because most app copy composes it into a line.
  if (opts.title)
    toast.child(new Text(opts.title).style("bold").display("block").mB(2).foreground(accent()));
  const body = new Text().style("inline").preWrap();
  toast.child(body);
  host.child(toast);
  toastCount++;

  let dismissed = false;
  const dismiss = (reason: NotificationCloseReason): void => {
    if (dismissed) return;
    dismissed = true;
    opts.onClose?.(reason);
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

  toast.onClick(() => {
    opts.onClick?.();
    dismiss(2);
  });
  toast.own(desktopEnvironment().services.scheduler.frame(() => toast.opacity(1).translate(0, 0)));
  return { toast, body, dismiss };
}
