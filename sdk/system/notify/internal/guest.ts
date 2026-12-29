// The Linux desktop bridge needs action identity and close reasons from a
// toast. Keep this transport-facing API out of the public Wren Notify service.
import type { NotifyOptions } from "../../notify.ts";
import { actionRow, buildToast, type NotificationCloseReason, type ToastPicture } from "./toast.ts";

export interface GuestNotification {
  dismiss(): void;
}

export interface GuestNotifyOptions extends NotifyOptions {
  readonly urgency?: 0 | 1 | 2;
  /** Who says it. */
  readonly from?: { readonly name: string; readonly icon: ToastPicture | null };
  /** The sender's icon and a picture beside the text, where they take a while. */
  readonly laterIcon?: Promise<ToastPicture | null>;
  readonly picture?: Promise<ToastPicture | null>;
}

export function notifyGuest(
  text: string,
  opts: GuestNotifyOptions,
  onAction: (index: number) => void,
  onClose: (reason: NotificationCloseReason) => void,
  onDefault?: () => void,
): GuestNotification {
  const { toast, body, dismiss, icon, picture } = buildToast({
    ...opts,
    tone: opts.urgency === 2 ? "critical" : undefined,
    onClose,
    onClick: onDefault,
  });
  body.text(text);
  void opts.laterIcon?.then((found) => {
    if (found) icon(found);
  });
  void opts.picture?.then((found) => {
    if (found) picture(found);
  });
  if (opts.actions?.length)
    toast.child(
      actionRow(
        opts.actions,
        (_label, index) => {
          onAction(index);
        },
        dismiss,
      ),
    );
  const timeout = opts.timeout ?? 4500;
  if (timeout > 0)
    setTimeout(() => {
      dismiss(1);
    }, timeout);
  return {
    dismiss: () => {
      dismiss(3);
    },
  };
}
