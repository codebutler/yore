// Toast — the INERT spec for a transient body-level notification. Pure data: a
// positioned wrapper (fixed, bottom-center, stacked) holding the toast box +
// optional action button. The host realizes it through the ONE float primitive
// (renderer.mountInBody); there is no toast-specific DOM. The overlay POLICY
// (stacking offset, auto-dismiss timing) lives in the pc-os/overlay capability.
// Faithful to v1 .cb-toast (css/cb-desktop-icon.css).
import { Box, Text } from "/js/ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";

/** A toast action button — a label + a ZERO-ARG callback (no event forwarded). */
export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastProps {
  /** The message text. */
  text: string;
  /** Distance from the viewport bottom (px) — the policy bakes the stack offset in. */
  bottom: number;
  /** Stacking z-index (the policy passes the modal band; js/ui can't import Z). */
  zIndex: number;
  /** Optional action button. */
  action?: ToastAction;
  /** Called to remove the toast (the action button dismisses after firing). */
  onDismiss: () => void;
}

// v1 .cb-toast: bg-window, 1px accent/0.6 border, 2 2 0 accent/0.2 shadow.
const BOX_STYLE: StyleObject = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  padding: "10px 14px",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg) / 0.95)",
  font: "14px 'VT323', monospace",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
  pointerEvents: "auto",
};
const BTN_STYLE: StyleObject = {
  marginLeft: "auto",
  padding: "2px 8px",
  border: "1px solid rgb(var(--c-accent) / 0.6)",
  background: "transparent",
  color: "rgb(var(--c-accent) / 1)",
  font: "inherit",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
};

/**
 * Build the inert toast spec. The action button's onClick IGNORES its event arg
 * and calls `action.onAction()` with ZERO arguments (then dismisses) — the SES
 * contract that nothing host-derived reaches a compartment callback.
 */
export function Toast(props: ToastProps): ElementSpec {
  const action = props.action;
  return (
    <Box
      data-toast=""
      style={{
        position: "fixed",
        bottom: `${props.bottom}px`,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: props.zIndex,
        // The wrapper itself is click-through; only the toast box catches pointers.
        pointerEvents: "none",
      }}
    >
      <Box style={BOX_STYLE}>
        <Text>{props.text}</Text>
        {action ? (
          <Box
            role="button"
            tabIndex={0}
            data-toast-action=""
            style={BTN_STYLE}
            onClick={() => {
              action.onAction();
              props.onDismiss();
            }}
          >
            {action.label}
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
