// The Linux desktop bridge needs action identity and close reasons from a
// toast. Keep this transport-facing API out of the public Wren Notify service.
import type { NotifyOptions } from "../../notify.ts";
import { actionRow, buildToast, type NotificationCloseReason } from "./toast.ts";

export interface GuestNotification {
  dismiss(): void;
}

export function notifyGuest(
  text: string,
  opts: NotifyOptions,
  onAction: (index: number) => void,
  onClose: (reason: NotificationCloseReason) => void,
  onDefault?: () => void,
): GuestNotification {
  const { toast, body, dismiss } = buildToast({ ...opts, onClose, onClick: onDefault });
  body.text(text);
  if (opts.actions?.length)
    toast.child(actionRow(opts.actions, (_label, index) => onAction(index), dismiss));
  const timeout = opts.timeout ?? 4500;
  if (timeout > 0) setTimeout(() => dismiss(1), timeout);
  return { dismiss: () => dismiss(3) };
}
