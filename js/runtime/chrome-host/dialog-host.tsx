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
import { makeEmotionInstance } from "/js/platform/dom/renderer/emotion-css.ts";
import { adoptResetSheet } from "/js/platform/dom/renderer/base-sheets.ts";
import { Window } from "/js/platform/dom/renderer/widgets/window.tsx";
import { Box } from "/js/ui/primitives.ts";
import { dialogButtonRecipe } from "/js/ui/recipes/dialog.ts";
import { closeWindow, activeWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { attachSheetGlue } from "/js/runtime/chrome-host/sheet-host.ts";
import type { WidgetTree } from "/js/ui/types.ts";

// The action-row button look. v1 styles BOTH the Cancel and OK buttons with the
// same `.cb-dialog-btn` (css/cb-dialog.css) — only the affirmative one adds
// `.primary`. So a dialog button is rendered through dialogButtonRecipe (the
// shared v1-`.cb-dialog-btn` port) with a `primary` variant for the default
// action, NOT the generic Button widget (whose `default` md geometry — 14px /
// 3px 12px — is narrower than v1's 15px / 3px 16px / 72px-min Cancel button).
export type DialogButtonVariant = "default" | "primary";

export interface DialogButton {
  label: string;
  value: unknown;
  variant?: DialogButtonVariant;
}

export interface DialogConfig {
  title?: string;
  body: WidgetTree;
  // Rendered left → right; the last is conventionally the primary.
  buttons: DialogButton[];
  // Resolved on × / Escape / scrim mousedown.
  cancelValue: unknown;
  // Resolved on Enter (defaults to the last button's value).
  acceptValue?: unknown;
  width?: number;
  height?: number;
  // Focus + select the first input/textarea in the body after mount.
  initialFocus?: "input";
}

let dialogSeq = 0;

// One sheet per parent window (D11): instanceKey → cancel fn for the currently
// open sheet. Opening a second dialog while a window is focused cancels the prior.
const openSheets = new Map<string, () => void>();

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

    let settled = false;
    let dispose: (() => void) | null = null;
    let offKeys: (() => void) | null = null;
    let sheetTeardown: (() => void) | null = null;

    const settle = (value: unknown): void => {
      if (settled) return;
      settled = true;
      offKeys?.();
      sheetTeardown?.();
      if (parentKey) openSheets.delete(parentKey);
      // Triggers the WM teardown (onBeforeClose guard, popModal, unregister,
      // el.remove, onClose). onClose → settle is a no-op now (settled=true).
      closeWindow(key);
      dispose?.();
      if (host.parentNode) host.parentNode.removeChild(host);
      resolve(value);
    };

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
        {cfg.buttons.map((b) => (
          <Box
            role="button"
            tabIndex={0}
            style={dialogButtonRecipe({ variant: b.variant ?? "default" })}
            onClick={() => settle(b.value)}
          >
            {b.label}
          </Box>
        ))}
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

    // D11: cancel any prior sheet on this parent, then claim the slot.
    if (parentKey) {
      openSheets.get(parentKey)?.();
      openSheets.set(parentKey, () => settle(cfg.cancelValue));
    }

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

      // Esc → cancel, Enter → accept. Capture-phase document listener so it wins
      // over app handlers while the dialog is up (v1 used the keyboard broker).
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === "Escape") {
          e.preventDefault();
          settle(cfg.cancelValue);
        } else if (e.key === "Enter") {
          e.preventDefault();
          settle(cfg.acceptValue ?? cfg.buttons[cfg.buttons.length - 1]?.value);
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
          // querySelector returns Element|null; narrow to the two concrete types
          // that can match "input, textarea" — both carry a native .select().
          const field = shadow.querySelector("input, textarea");
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
            field.focus();
            field.select();
            return;
          }
        }
        const buttons = shadow.querySelectorAll('[role="button"]');
        // NodeList[n] is Element in DOM types (no undefined); guard both the
        // out-of-bounds case (length === 0) and the HTMLElement subtype before
        // calling .focus() (focus lives on HTMLElement, not Element).
        const last = buttons.length > 0 ? buttons[buttons.length - 1] : null;
        if (last instanceof HTMLElement) last.focus();
      });
    });
  });
}
