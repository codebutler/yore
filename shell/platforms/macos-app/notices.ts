// A packaged app draws its notices in a window of its own. One asked for
// while it has none (the file it was launched with is not there) waits for
// the first window; if the app stays without one, a dialog says it.
import { on as busOn } from "../../../sdk/system/bus.ts";
import { messageDialog } from "../../../sdk/system/dialog.ts";
import { drawnNotices } from "../../../sdk/system/notify/internal/drawn.ts";
import type { NotifyWorkerTransport } from "../../../sdk/system/notify/internal/transport.ts";
import type { NotifyOptions, ProgressUpdate } from "../../../sdk/system/notify.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { TOPIC_WINDOW_REVEALED } from "../../../sdk/system/windows/internal/window-system-events.ts";

/** The app's windows, as its notices need them. */
export interface NoticeWindows {
  /** Whether there is one, on screen or not. */
  any(): boolean;
  /** Whether one is on screen now. */
  shown(): boolean;
  /** Calls back each time one comes on screen. */
  onShown(callback: () => void): () => void;
}

export function noticeWindows(windows: DesktopWindowSystem): NoticeWindows {
  return {
    any: () => windows.windows().length > 0,
    shown: () => windows.windows().some((win) => windowSystem(win).frameState().visible),
    onShown: (callback) =>
      busOn(TOPIC_WINDOW_REVEALED, () => {
        callback();
      }),
  };
}

export interface WindowNotices extends NotifyWorkerTransport {
  /** The app has opened what it opens by itself: from now on a notice with
   *  no window to show it in is said in a dialog. */
  launched(): void;
  /** What still waits is not said any more. */
  dispose(): void;
}

/** One notice that waits. */
interface Waiting {
  /** In the window that is there now. */
  draw(): void;
  /** With no window; false when it goes on waiting (a job's progress). */
  say(): boolean;
}

async function sayInDialog(
  text: string,
  opts: NotifyOptions,
  onAction: ((label: string) => void) | undefined,
  signal: AbortSignal,
): Promise<void> {
  const label = await messageDialog(text, {
    ...(opts.title === undefined ? {} : { title: opts.title }),
    ...(opts.actions?.length ? { buttons: opts.actions } : {}),
    signal,
  });
  if (label !== null && opts.actions?.includes(label)) onAction?.(label);
}

export function windowNotices(
  windows: NoticeWindows,
  drawn: NotifyWorkerTransport = drawnNotices,
  dialog: typeof sayInDialog = sayInDialog,
): WindowNotices {
  const waiting = new Set<Waiting>();
  let isLaunched = false;
  const stop = windows.onShown(() => {
    for (const notice of [...waiting]) {
      waiting.delete(notice);
      notice.draw();
    }
  });

  function sayWaiting() {
    if (!isLaunched || windows.any()) return;
    for (const notice of [...waiting]) if (notice.say()) waiting.delete(notice);
  }

  const notices: WindowNotices = {
    show(text, opts, onAction) {
      if (windows.shown()) return drawn.show(text, opts, onAction);
      const closed = new AbortController();
      let handle: { dismiss(): void } | null = null;
      const notice: Waiting = {
        draw() {
          handle = drawn.show(text, opts, onAction);
        },
        say() {
          dialog(text, opts, onAction, closed.signal).catch((error: unknown) => {
            console.error("[notify] a notice could not be shown:", text, error);
          });
          return true;
        },
      };
      waiting.add(notice);
      sayWaiting();
      return {
        dismiss() {
          waiting.delete(notice);
          closed.abort();
          handle?.dismiss();
        },
      };
    },
    progress(text, opts, onAction) {
      if (windows.shown()) return drawn.progress(text, opts, onAction);
      let handle: ReturnType<NotifyWorkerTransport["progress"]> | null = null;
      // How far the job is, for the window that comes.
      let at: ProgressUpdate = {};
      const notice: Waiting = {
        draw() {
          handle = drawn.progress(at.text ?? text, opts, onAction);
          handle.update(at);
        },
        say: () => false,
      };
      waiting.add(notice);
      return {
        update(progress) {
          if (handle) handle.update(progress);
          else at = { ...progress, text: progress.text ?? at.text ?? text };
        },
        done(final) {
          if (handle) {
            handle.done(final);
            return;
          }
          // Over before anybody saw it: only how it ended is news.
          waiting.delete(notice);
          if (final !== undefined)
            notices.show(final, opts.title === undefined ? {} : { title: opts.title });
        },
        dismiss() {
          waiting.delete(notice);
          handle?.dismiss();
        },
      };
    },
    launched() {
      isLaunched = true;
      sayWaiting();
    },
    dispose() {
      stop();
      waiting.clear();
    },
  };
  return notices;
}
