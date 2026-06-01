// Dialog host (spec §"dialog-host"). A system dialog is a MODAL Window: the
// Window widget's `modal: true` already wires the WM scrim (pointer-blocking) +
// centering + z-band; this host adds the realize-into-a-fresh-shadow plumbing +
// the button/Esc/Enter → promise resolution that v1's openDialog did on top of
// mountWindow.
//
// System-built (NOT sandboxed): the host builds the dialog tree directly with
// the host pc-ui widgets and realizes it via mountWidget (same shadow + emotion
// setup as launchApp). The `pc-os/dialog` facade (alert/confirm/prompt/custom)
// is the app-facing surface; apps pass a message string or an inert body
// WidgetTree (customDialog) — no DOM node crosses the membrane.
//
// Resolution: a button resolves its value + closes the window; the titlebar ×
// (onClose), Escape, resolve the cancelValue; Enter resolves acceptValue. The
// single settle() path drops the key listener, closes the window (the WM
// teardown — popModal + remove), disposes the Solid root, removes the host div.
//
// Faithful to v1 js/dialog.js + css/cb-dialog.css (the .cb-dialog-body padding /
// font-size, the button row gap/padding). DEFERRED (noted): scrim-click → cancel
// (needs a WM hook; ×/Esc/Cancel cover dismissal), sheet (parented) dialogs,
// single-dialog-per-target concurrency (modals just stack for now).
import { mountWidget } from "/js/lib/pc-ui-dom/renderer.ts";
import { makeEmotionInstance } from "/js/lib/pc-ui-dom/emotion-css.ts";
import { adoptResetSheet } from "/js/lib/pc-ui-dom/base-sheets.ts";
import { Window } from "/js/lib/pc-ui-dom/widgets/window.tsx";
import { Box } from "/js/lib/pc-ui/primitives.ts";
import { Button, type ButtonVariant } from "/js/lib/pc-ui/widgets/button.tsx";
import { closeWindow } from "/js/system/window-manager/index.ts";
import type { WidgetTree } from "/js/lib/pc-ui/types.ts";

export interface DialogButton {
  label: string;
  value: unknown;
  variant?: ButtonVariant;
}

export interface DialogConfig {
  title?: string;
  body: WidgetTree;
  // Rendered left → right; the last is conventionally the primary.
  buttons: DialogButton[];
  // Resolved on × / Escape.
  cancelValue: unknown;
  // Resolved on Enter (defaults to the last button's value).
  acceptValue?: unknown;
  width?: number;
  height?: number;
  // Focus + select the first input/textarea in the body after mount.
  initialFocus?: "input";
}

let dialogSeq = 0;

export function openDialog(cfg: DialogConfig): Promise<unknown> {
  return new Promise((resolve) => {
    const key = `dialog:${++dialogSeq}`;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });

    let settled = false;
    let dispose: (() => void) | null = null;
    let offKeys: (() => void) | null = null;

    const settle = (value: unknown): void => {
      if (settled) return;
      settled = true;
      offKeys?.();
      // Triggers the WM teardown (onBeforeClose guard, popModal, unregister,
      // el.remove, onClose). onClose → settle is a no-op now (settled=true).
      closeWindow(key);
      dispose?.();
      if (host.parentNode) host.parentNode.removeChild(host);
      resolve(value);
    };

    const buttonRow = Box({
      style: { display: "flex", justifyContent: "flex-end", gap: "8px", padding: "0 12px 12px" },
      children: cfg.buttons.map((b) =>
        Button({ variant: b.variant ?? "default", onClick: () => settle(b.value), children: b.label }),
      ),
    });
    const bodyWrap = Box({
      style: { padding: "16px 16px 18px", fontSize: "17px", lineHeight: "1.3", whiteSpace: "pre-wrap", flex: "1 1 auto" },
      children: cfg.body,
    });

    const winSpec = Window({
      title: cfg.title ?? "",
      instanceKey: key,
      modal: true,
      center: true,
      width: cfg.width ?? 340,
      height: cfg.height ?? 156,
      noMinimize: true,
      noMaximize: true,
      noCollapse: true,
      noResize: true,
      noTaskButton: true,
      onClose: () => settle(cfg.cancelValue),
      children: Box({
        style: { display: "flex", flexDirection: "column", height: "100%" },
        children: [bodyWrap, buttonRow],
      }),
    });

    void adoptResetSheet(shadow).then(() => {
      const css = makeEmotionInstance(shadow);
      dispose = mountWidget(() => winSpec, shadow, css) as () => void;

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

      if (cfg.initialFocus === "input") {
        requestAnimationFrame(() => {
          const field = shadow.querySelector("input, textarea") as
            | (HTMLElement & { select?: () => void })
            | null;
          field?.focus();
          field?.select?.();
        });
      }
    });
  });
}
