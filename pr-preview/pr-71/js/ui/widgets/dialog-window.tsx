// DialogWindow — the INERT spec for a system dialog (alert/confirm/prompt/custom):
// a modal/sheet Window holding the message body + a right-aligned action-button
// row. Pure data — the agnostic opener (js/runtime/dialog/dialog-host.ts) mounts it
// via the renderer's mountWindowHost, drives the promise via DialogController, and
// wires the capture-phase keys + initial focus + sheet glue. Faithful to v1
// css/cb-dialog.css (body padding/font, the .cb-dialog-buttons row, the
// .cb-dialog-btn[.primary] action sizing).
//
// (This is the REAL modal dialog — it composes the actual Window widget. The
// sibling Dialog in ./dialog.tsx is the gallery's self-framed pixel-parity mock,
// which draws its own titlebar and never mounts; the two are intentionally
// separate.) Window is the one platform/dom widget js/ui references — the same
// documented exception the js/ui barrel makes by re-exporting it for apps.
import { Box } from "/js/ui/primitives.ts";
import { Window } from "/js/platform/dom/renderer/widgets/window.tsx";
import { dialogButtonRecipe } from "/js/ui/recipes/dialog.ts";
import type { ElementSpec, WidgetTree } from "/js/ui/types.ts";

/** One action button — label + the value it resolves the dialog with. The LAST
 *  button in the row is the default action (Enter / initial focus). */
export interface DialogButtonSpec {
  label: string;
  value: unknown;
  variant?: "default" | "primary";
}

export interface DialogWindowProps {
  title: string;
  /** The message string or an inert body WidgetTree (customDialog). */
  body: WidgetTree;
  buttons: DialogButtonSpec[];
  width: number;
  height: number;
  /** The dialog window's own stable key. */
  instanceKey: string;
  /** The focused window this dialog is a SHEET of, or null for a desktop modal. */
  parentKey: string | null;
  /** Resolve value for the titlebar-× / scrim-dismiss (the host wires Esc to it). */
  cancelValue: unknown;
  /** Fired by a button click, the titlebar ×, or a scrim mousedown — the host's
   *  DialogController.settle. */
  onSettle: (value: unknown) => void;
}

/**
 * Build the inert dialog Window spec. The default (last) action button carries
 * `data-dialog-default` so the host can focus it post-mount with a single query
 * (no realize-time element capture needed).
 */
export function DialogWindow(props: DialogWindowProps): ElementSpec {
  const lastIdx = props.buttons.length - 1;

  // v1 `.cb-dialog-buttons` (cb-dialog.css): right-aligned flex row, gap 8px,
  // padding 0 12px 12px. Each button is a `.cb-dialog-btn` (the default action
  // also `.primary`) via dialogButtonRecipe so its 15px / 3px-16px / 72px-min
  // sizing + OK focus ring match v1.
  const buttonRow = (
    <Box style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "8px", padding: "0 12px 12px" }}>
      {props.buttons.map((b, i) => (
        <Box
          role="button"
          tabIndex={0}
          data-dialog-default={i === lastIdx ? "" : undefined}
          style={dialogButtonRecipe({ variant: b.variant ?? "default" })}
          onClick={() => props.onSettle(b.value)}
        >
          {b.label}
        </Box>
      ))}
    </Box>
  );

  const bodyWrap = (
    <Box style={{ padding: "16px 16px 18px", fontSize: "17px", lineHeight: "1.3", whiteSpace: "pre-wrap", flex: "1 1 auto" }}>
      {props.body}
    </Box>
  );

  return (
    <Window
      title={props.title}
      instanceKey={props.instanceKey}
      modal={true}
      center={props.parentKey == null}
      sheet={props.parentKey ? { instanceKey: props.parentKey } : undefined}
      noTitlebar={props.parentKey != null}
      // v1 dialogs are shrink-to-fit, min-width 280 (cb-dialog.css); a confirm
      // lands ~280×116 (the v1 shell-parity ref). v2 windows need explicit dims.
      width={props.width}
      height={props.height}
      noMinimize={true}
      noMaximize={true}
      noCollapse={true}
      noResize={true}
      noTaskButton={true}
      onClose={() => props.onSettle(props.cancelValue)}
      // Dismiss-to-cancel for BOTH kinds: a desktop modal's WM scrim AND a sheet's
      // body dim route through this (the realizer/WM glue uses it as the sheet
      // dim-dismiss now, so it must be wired even when parentKey is set).
      onScrimDismiss={() => props.onSettle(props.cancelValue)}
    >
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        {bodyWrap}
        {buttonRow}
      </Box>
    </Window>
  );
}
