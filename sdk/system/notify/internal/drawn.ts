// Notices this desktop draws itself, as toasts in its corner: what Notify
// shows where the host has no notices of its own (transport.ts).
import { Progress } from "../../../gui/toolkit.ts";
import { actionRow, buildToast } from "./toast.ts";
import type { NotifyWorkerTransport } from "./transport.ts";

export const drawnNotices: NotifyWorkerTransport = {
  show(text, opts, onAction) {
    const timeout = opts.timeout ?? 4500;
    const { toast, body, dismiss } = buildToast(opts);
    body.text(text);
    if (opts.actions?.length) toast.child(actionRow(opts.actions, onAction, dismiss));
    if (timeout > 0)
      setTimeout(() => {
        dismiss(1);
      }, timeout);
    return {
      dismiss: () => {
        dismiss(3);
      },
    };
  },
  progress(text, opts, onAction) {
    const { toast, body, dismiss } = buildToast(opts);
    body.text(text);
    const bar = new Progress().wFull().mT(6).h(12).value(null);
    toast.child(bar);
    const actions = opts.actions?.length ? actionRow(opts.actions, onAction, dismiss) : null;
    if (actions) toast.child(actions);
    return {
      update(progress) {
        if (progress.text != null) body.text(progress.text);
        if (progress.value == null || !progress.max) bar.value(null);
        else bar.value((progress.value / progress.max) * 100);
      },
      done(finalText) {
        if (finalText != null) body.text(finalText);
        bar.dispose();
        actions?.dispose();
        setTimeout(() => {
          dismiss(1);
        }, 2000);
      },
      dismiss() {
        dismiss(3);
      },
    };
  },
};
