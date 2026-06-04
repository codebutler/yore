// Dialog host. A system dialog is a MODAL Window: the Window widget's
// `modal: true` already wires the WM scrim (pointer-blocking) + centering +
// z-band; this host adds the realize-into-a-fresh-shadow plumbing + the
// button/Esc/Enter/scrim-click → promise resolution that v1's dialog-host.js
// provided on top of the modal machinery.
//
// System-built (NOT sandboxed): the host builds the dialog tree directly with
// the host pc-ui widgets and realizes it via mountWidget (same shadow + emotion
// setup as launchApp). The `pc-os/dialog` facade (alert/confirm/prompt/custom)
// is the app-facing surface; apps pass a message string or an inert body
// WidgetTree (customDialog) — no DOM node crosses the membrane.
//
// Resolution: a button resolves its value + closes the window; the titlebar ×
// (onClose), Escape, or a scrim mousedown resolve the cancelValue; Enter
// resolves acceptValue. The single settle() path drops the key listener, closes
// the window (WM teardown — popModal + remove), disposes the Solid root,
// removes the host div.
//
// Faithful to v1 js/dialog.js + css/cb-dialog.css (the .cb-dialog-body padding
// / font-size, the button row gap/padding, the backdrop-click → cancel).
import { mountWidget } from "/js/platform/dom/renderer/renderer.ts";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import { makeEmotionInstance } from "/js/platform/dom/renderer/emotion-css.ts";
import { adoptResetSheet } from "/js/platform/dom/renderer/base-sheets.ts";
import { Window } from "/js/platform/dom/renderer/widgets/window.tsx";
import { Box } from "/js/ui/primitives.ts";
import { dialogButtonRecipe } from "/js/ui/recipes/dialog.ts";
import { closeWindow, activeWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { attachSheetGlue } from "/js/platform/dom/dialog/sheet-host.ts";
import { createDialogSession, type DialogSurface } from "/js/runtime/chrome-host/dialog-controller.ts";
import type { DialogConfig } from "/js/platform/contract/dialog.ts";

// The action-row button look. v1 styles BOTH the Cancel and OK buttons with the
// same `.cb-dialog-btn` (css/cb-dialog.css) — only the affirmative one adds
// `.primary`. So a dialog button is rendered through dialogButtonRecipe (the
// shared v1-`.cb-dialog-btn` port) with a `primary` variant for the default
// action, NOT the generic Button widget (whose `default` md geometry — 14px /
// 3px 12px — is narrower than v1's 15px / 3px 16px / 72px-min Cancel button).
// DialogConfig / DialogButton / DialogButtonVariant are the contract's types.

let dialogSeq = 0;

export function openDialog(cfg: DialogConfig): Promise<unknown> {
  return new Promise((resolve) => {
    const key = `dialog:${++dialogSeq}`;
    // Sheet mode (D4/D10): if a window is focused, the dialog attaches to it as a
    // SHEET (sliding from its titlebar); with no focused window it's a centered
    // desktop modal. Use ONLY the instanceKey string — the WindowEntry never leaves.
    const parentKey: string | null = activeWindow()?.instanceKey ?? null;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });

    let dispose: (() => void) | null = null;
    let offKeys: (() => void) | null = null;
    let sheetTeardown: (() => void) | null = null;
    // Action-button elements captured at realize-time via the _mount hook (in
    // render order), so the default-action focus targets the last one directly —
    // no `querySelectorAll('[role="button"]')` round-trip to re-find what we built.
    const buttonEls: HTMLElement[] = [];

    // The DOM teardown the agnostic DialogController drives on settle. The
    // resources (dispose/offKeys/sheetTeardown) are late-bound below at mount;
    // these closures read them when settle fires. closeWindow triggers the WM
    // teardown (onBeforeClose guard, popModal, unregister, el.remove, onClose);
    // onClose → settle is then a no-op (the session's settled guard).
    const surface: DialogSurface = {
      offKeys: () => offKeys?.(),
      detachSheet: () => sheetTeardown?.(),
      closeWindow: () => closeWindow(key),
      disposeMount: () => dispose?.(),
      removeHost: () => { if (host.parentNode) host.parentNode.removeChild(host); },
    };
    // The session owns the settle-once guard, the one-sheet-per-parent registry
    // (cancels any prior sheet on this parent), and the Esc/Enter→value decision.
    const session = createDialogSession(surface, {
      cancelValue: cfg.cancelValue,
      acceptValue: cfg.acceptValue ?? cfg.buttons[cfg.buttons.length - 1]?.value,
      parentKey,
      resolve,
    });
    const settle = session.settle;

    // v1 `.cb-dialog-buttons` (cb-dialog.css:64-67 + .cb-actions base): a
    // right-aligned, center-cross-axis flex row, gap 8px, padding 0 12px 12px.
    // Each button is a `.cb-dialog-btn` (the default action also `.primary`),
    // rendered via dialogButtonRecipe so its 15px / 3px-16px / 72px-min sizing
    // and the OK focus ring match v1.
    const buttonRow = (
      <Box
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: "8px",
          padding: "0 12px 12px",
        }}
      >
        {cfg.buttons.map((b) => {
          const btnSpec = (
            <Box
              role="button"
              tabIndex={0}
              style={dialogButtonRecipe({ variant: b.variant ?? "default" })}
              onClick={() => settle(b.value)}
            >
              {b.label}
            </Box>
          );
          setMountHook(btnSpec, (el) => buttonEls.push(el));
          return btnSpec;
        })}
      </Box>
    );

    const bodyWrap = (
      <Box
        style={{
          padding: "16px 16px 18px",
          fontSize: "17px",
          lineHeight: "1.3",
          whiteSpace: "pre-wrap",
          flex: "1 1 auto",
        }}
      >
        {cfg.body}
      </Box>
    );

    const winSpec = (
      <Window
        title={cfg.title ?? ""}
        instanceKey={key}
        modal={true}
        center={parentKey == null}
        sheet={parentKey ? { instanceKey: parentKey } : undefined}
        noTitlebar={parentKey != null}
        // v1 dialogs are shrink-to-fit, clamped `min-width: 280px` (cb-dialog.css)
        // with the height following the body + action row — a confirm lands at
        // ~280×116 (the v1 shell-parity ref). v2 windows need explicit dims, so a
        // dialog with no caller-set size defaults to that measured v1 box.
        width={cfg.width ?? 280}
        height={cfg.height ?? 116}
        noMinimize={true}
        noMaximize={true}
        noCollapse={true}
        noResize={true}
        noTaskButton={true}
        onClose={() => settle(cfg.cancelValue)}
        onScrimDismiss={parentKey == null ? () => settle(cfg.cancelValue) : undefined}
      >
        <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
          {bodyWrap}
          {buttonRow}
        </Box>
      </Window>
    );

    void adoptResetSheet(shadow).then(() => {
      const css = makeEmotionInstance(shadow);
      dispose = mountWidget(() => winSpec, shadow, css);

      // Sheet glue (D4-D8): body-only dim + one-time parent slide + per-rAF
      // follow + parent body inert. Runs after mount so the WM-registered els
      // resolve. The sheet is NOT a WM-scrim modal — pushModal skips the scrim
      // for parentKey-set entries, and the sheet host owns the dim.
      if (parentKey) {
        sheetTeardown = attachSheetGlue(key, parentKey, () => settle(cfg.cancelValue));
      }

      // Esc → cancel, Enter → accept (the value decision lives in the session).
      // Capture-phase document listener so it wins over app handlers while the
      // dialog is up (v1 used the keyboard broker).
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === "Escape" || e.key === "Enter") {
          e.preventDefault();
          session.onKey(e.key);
        }
      };
      document.addEventListener("keydown", onKey, true);
      offKeys = () => document.removeEventListener("keydown", onKey, true);

      // Initial focus (v1 `(field || ok || win).focus()`): a body input when one
      // is requested (prompt/custom), else the default action button so its
      // dashed focus ring shows (v1's confirm/alert focus the OK button). The
      // action row's last [role="button"] is the primary/OK.
      requestAnimationFrame(() => {
        if (cfg.initialFocus === "input") {
          // The body input/textarea is CALLER-supplied (cfg.body), not built by
          // this host — so it is found by querySelector, the one element the
          // dialog legitimately does not own. Narrow to the two concrete types
          // that can match "input, textarea" — both carry a native .select().
          const field = shadow.querySelector("input, textarea");
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
            field.focus();
            field.select();
            return;
          }
        }
        // Default action: focus the last action button (conventionally the
        // primary), captured at realize-time — no DOM re-query.
        const last = buttonEls.length > 0 ? buttonEls[buttonEls.length - 1] : null;
        last?.focus();
      });
    });
  });
}
