// Dialog host — AGNOSTIC policy (js/runtime). A system dialog IS a modal Window:
// the inert DialogWindow spec (js/ui) carries the modal/sheet flags the WM honors;
// this opener composes it with the renderer's mountWindowHost primitive + the
// DialogController session (settle/Esc/Enter/one-sheet-per-parent) + the sheet
// glue. It holds no platform-specific DOM of its own — the fresh shadow host comes
// from the renderer op, so swapping the renderer swaps how a dialog mounts.
//
// System-built (NOT sandboxed): the opener builds the dialog tree with the host
// pc-ui widgets. The `pc-os/dialog` facade (alert/confirm/prompt/custom) is the
// app-facing surface; apps pass a message string or an inert body WidgetTree —
// no DOM node crosses the membrane.
//
// Resolution: a button resolves its value + closes the window; the titlebar ×
// (onClose), Escape, or a scrim mousedown resolve the cancelValue; Enter resolves
// acceptValue. The single settle() path (DialogController) drops the key listener,
// closes the window (WM teardown — popModal + remove), disposes the mount, removes
// the host. Faithful to v1 js/dialog.js + css/cb-dialog.css.
import { activePlatform } from "/js/platform/contract/index.ts";
import { DialogWindow } from "/js/ui/widgets/dialog-window.tsx";
import { closeWindow, activeWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { attachSheetGlue } from "/js/runtime/dialog/sheet-host.ts";
import { createDialogSession, type DialogSurface } from "/js/runtime/chrome-host/dialog-controller.ts";
import type { DialogConfig } from "/js/platform/contract/dialog.ts";

let dialogSeq = 0;

export function openDialog(cfg: DialogConfig): Promise<unknown> {
  return new Promise((resolve) => {
    const key = `dialog:${++dialogSeq}`;
    // Sheet mode: if a window is focused, the dialog attaches to it as a SHEET
    // (sliding from its titlebar); with no focused window it's a centered desktop
    // modal. Use ONLY the instanceKey string — the WindowEntry never leaves.
    const parentKey: string | null = activeWindow()?.instanceKey ?? null;

    let host: { shadow: ShadowRoot; dispose: () => void } | null = null;
    let offKeys: (() => void) | null = null;
    let sheetTeardown: (() => void) | null = null;

    // The DOM teardown the agnostic DialogController drives on settle. The mount
    // host (from renderer.mountWindowHost) disposes the Solid root AND removes the
    // host div in one dispose(), so disposeMount covers removeHost (a no-op).
    // closeWindow triggers the WM teardown (onBeforeClose guard, popModal,
    // unregister, el.remove, onClose); onClose → settle is then a session no-op.
    const surface: DialogSurface = {
      offKeys: () => offKeys?.(),
      detachSheet: () => sheetTeardown?.(),
      closeWindow: () => closeWindow(key),
      disposeMount: () => host?.dispose(),
      removeHost: () => {},
    };
    const session = createDialogSession(surface, {
      cancelValue: cfg.cancelValue,
      acceptValue: cfg.acceptValue ?? cfg.buttons[cfg.buttons.length - 1]?.value,
      parentKey,
      resolve,
    });
    const settle = session.settle;

    // The inert dialog spec (modal/sheet Window + body + action-button row) is a
    // js/ui widget; this opener only realizes it + drives the session. The default
    // button carries data-dialog-default for the post-mount focus query.
    const winSpec = DialogWindow({
      title: cfg.title ?? "",
      body: cfg.body,
      buttons: cfg.buttons,
      width: cfg.width ?? 280,
      height: cfg.height ?? 116,
      instanceKey: key,
      parentKey,
      cancelValue: cfg.cancelValue,
      onSettle: settle,
    });

    void activePlatform().renderer.mountWindowHost(() => winSpec).then((h) => {
      host = h;
      const shadow = h.shadow;

      // Sheet glue: body-only dim + one-time parent slide + per-rAF follow + parent
      // body inert. Runs after mount so the WM-registered els resolve. The sheet is
      // NOT a WM-scrim modal — pushModal skips the scrim for parentKey-set entries.
      if (parentKey) {
        sheetTeardown = attachSheetGlue(key, parentKey, () => settle(cfg.cancelValue));
      }

      // Esc → cancel, Enter → accept (the value decision lives in the session).
      // Capture-phase document listener so it wins over app handlers while up.
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === "Escape" || e.key === "Enter") {
          e.preventDefault();
          session.onKey(e.key);
        }
      };
      document.addEventListener("keydown", onKey, true);
      offKeys = () => document.removeEventListener("keydown", onKey, true);

      // Initial focus (v1 `(field || ok || win).focus()`): a body input when one is
      // requested (prompt/custom), else the default action button so its dashed
      // focus ring shows (v1's confirm/alert focus the OK button).
      requestAnimationFrame(() => {
        if (cfg.initialFocus === "input") {
          const field = shadow.querySelector("input, textarea");
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
            field.focus();
            field.select();
            return;
          }
        }
        const def = shadow.querySelector("[data-dialog-default]");
        if (def instanceof HTMLElement) def.focus();
      });
    });
  });
}
