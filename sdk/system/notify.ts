/**
 * Shows a small notice in the corner of the desktop that goes away by itself.
 *
 * A click dismisses it early. Use it for news that needs no answer; a
 * question belongs in a Dialog.
 *
 * @example
 * ```wren
 * import "system/notify" for Notify
 * Notify.show("Copied 12 characters", {"title": "Clipboard"})
 * var n = Notify.progress("Working…")
 * n.update({"value": 1, "max": 2})
 * n.done("Finished")
 * ```
 *
 * @example
 * ```ts
 * import { notify, notifyProgress } from "../../sdk/system/notify.ts";
 * notify("Copied 12 characters", { title: "Clipboard" });
 * const job = notifyProgress("Working…");
 * job.update({ value: 1, max: 2 });
 * job.done("Finished");
 * ```
 *
 * @wren-service
 */
import { desktopEnvironment } from "./environment/internal/ui-environment.ts";
// Shared transient desktop notifications. The complete surface is ordinary
// YoreUI composition; the renderer owns the final screen-level mount.

import {
  Box,
  Button,
  Progress,
  accentColor as accent,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  rgbColor as rgb,
  Text,
} from "../gui/toolkit.ts";
import type { Dispose } from "../gui/widget-kernel.ts";

/** How a notification looks and how long it stays. */
export interface NotifyOptions {
  /** A bold line above the text. */
  title?: string;
  /** Milliseconds before it goes (4500 when none; 0: until clicked). */
  timeout?: number;
  /** Button labels along the bottom; pressing one reports its label to
   *  onAction and dismisses the notification. */
  actions?: readonly string[];
}

/** A progress notification's options: it stays until it is dismissed. */
export type ProgressNotifyOptions = Omit<NotifyOptions, "timeout">;

/** Makes a Notification: assigned by its static block (the constructor is private). */
let notification: (dismiss: () => void) => Notification;

/** A notification on the desktop: dismiss it early. */
export class Notification {
  readonly #dismiss: () => void;

  static {
    notification = (dismiss) => new Notification(dismiss);
  }

  private constructor(dismiss: () => void) {
    this.#dismiss = dismiss;
  }

  /** Takes it away now (nothing happens if it is already gone). */
  dismiss(): void {
    this.#dismiss();
  }
}

/** Progress a long job reports: new text, and how far along it is. */
export interface ProgressUpdate {
  /** New text for the notification. */
  text?: string;
  /** How much is done, out of max. */
  value?: number;
  /** How much there is in all; no value or max: the bar just moves. */
  max?: number;
}

/** Makes a ProgressNotification: assigned by its static block (the constructor is private). */
let progressNotification: (
  update: (progress: ProgressUpdate) => void,
  done: (text?: string) => void,
  dismiss: () => void,
) => ProgressNotification;

/** A notification with a progress bar, for a job that takes a while. */
export class ProgressNotification {
  readonly #update: (progress: ProgressUpdate) => void;
  readonly #done: (text?: string) => void;
  readonly #dismiss: () => void;

  static {
    progressNotification = (update, done, dismiss) =>
      new ProgressNotification(update, done, dismiss);
  }

  private constructor(
    update: (progress: ProgressUpdate) => void,
    done: (text?: string) => void,
    dismiss: () => void,
  ) {
    this.#update = update;
    this.#done = done;
    this.#dismiss = dismiss;
  }

  /** Changes its text, or moves its bar (value out of max). */
  update(progress: ProgressUpdate = {}): void {
    this.#update(progress);
  }

  /** The job is over: shows text (if given), drops the bar and goes two seconds later. */
  done(text?: string): void {
    this.#done(text);
  }

  /** Takes it away now. */
  dismiss(): void {
    this.#dismiss();
  }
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
  unmountContainer = desktopEnvironment().mount(container).dispose;
  return container;
}

function actionRow(
  actions: readonly string[],
  onAction: ((label: string) => void) | undefined,
  dismiss: () => void,
): Box {
  const row = new Box().flexRow().gap(6).justify("end").mT(8);
  for (const label of actions) {
    row.child(
      new Button()
        .text(label)
        .padY(2)
        .padX(10)
        .foreground(fg())
        .background(bgButton())
        .border(fg(0.35))
        .onClick(() => {
          onAction?.(label);
          dismiss();
          return { type: "consume" };
        }),
    );
  }
  return row;
}

function buildToast(opts: { title?: string } = {}): {
  toast: Box;
  body: Text;
  dismiss: () => void;
} {
  const host = ensureContainer();
  const toast = new Box()
    .minW(180)
    .maxW(320)
    .padY(8)
    .padX(12)
    .background(bgWindow())
    .foreground(fg())
    .border(fg(0.35))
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
  toast.own(desktopEnvironment().services.scheduler.frame(() => toast.opacity(1).translate(0, 0)));
  return { toast, body, dismiss };
}

/**
 * Shows text as a notification in the corner; it goes by itself after a few seconds.
 *
 * With `actions`, each label is a button; pressing one calls onAction with
 * that label and takes the notification away.
 *
 * @example
 * ```wren
 * import "system/notify" for Notify
 * var n = Notify.show("Saved", {"timeout": 0})
 * n.dismiss()
 * Notify.show("Printer jammed", {"actions": ["Retry", "Cancel"]}) {|label|
 *   System.print(label)
 * }
 * ```
 *
 * @example
 * ```ts
 * import { notify } from "../../sdk/system/notify.ts";
 * const saved = notify("Saved", { timeout: 0 });
 * saved.dismiss();
 * notify("Printer jammed", { actions: ["Retry", "Cancel"] }, (label) => {
 *   if (label === "Retry") console.log("retrying");
 * });
 * ```
 *
 * @wren-name show
 * @wren-callback onAction once
 */
export function notify(
  text: string,
  opts: NotifyOptions = {},
  onAction?: (label: string) => void,
): Notification {
  const timeout = opts.timeout ?? 4500;
  const { toast, body, dismiss } = buildToast(opts);
  body.text(text);
  if (opts.actions?.length) toast.child(actionRow(opts.actions, onAction, dismiss));
  if (timeout > 0) setTimeout(dismiss, timeout);
  return notification(dismiss);
}

/**
 * Shows text with a progress bar that stays until the job says it is done.
 *
 * @example
 * ```wren
 * import "system/notify" for Notify
 * var n = Notify.progress("Copying…", {"title": "Files"})
 * n.update({"text": "Copying 2 of 3", "value": 2, "max": 3})
 * n.done("Copied")
 * ```
 *
 * @example
 * ```ts
 * import { notifyProgress } from "../../sdk/system/notify.ts";
 * const copying = notifyProgress("Copying…", { title: "Files" });
 * copying.update({ text: "Copying 2 of 3", value: 2, max: 3 });
 * copying.done("Copied");
 * ```
 *
 * @wren-name progress
 * @wren-callback onAction once
 */
export function notifyProgress(
  text: string,
  opts: ProgressNotifyOptions = {},
  onAction?: (label: string) => void,
): ProgressNotification {
  const { toast, body, dismiss } = buildToast(opts);
  body.text(text);
  const bar = new Progress().wFull().mT(6).h(12).value(null);
  toast.child(bar);
  const actions = opts.actions?.length ? actionRow(opts.actions, onAction, dismiss) : null;
  if (actions) toast.child(actions);

  return progressNotification(
    (progress) => {
      if (progress.text != null) body.text(progress.text);
      if (progress.value == null || !progress.max) bar.value(null);
      else bar.value((progress.value / progress.max) * 100);
    },
    (finalText) => {
      if (finalText != null) body.text(finalText);
      bar.dispose();
      actions?.dispose();
      setTimeout(dismiss, 2000);
    },
    dismiss,
  );
}
