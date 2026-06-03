// Functional probe for pc-os/overlay (body-level toast notifications).
//
// Validates that a chrome compartment can show a toast and that:
//   - The toast appears in document.body (above all windows).
//   - durationMs auto-dismiss works.
//   - action.onAction is invoked with ZERO arguments (no click Event forwarded).
//   - dismiss() removes the toast early.
//
// The e2e confirms:
//   - A div with the toast text exists in document.body after toast() is called.
//   - After dismiss() or the timer, it's gone.
//   - The action probe writes to [data-probe-action-fired] when invoked.
//
// NOT a shipping app — used by overlay-probe-e2e.
import { Window, Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { toast } from "pc-os/overlay";
import type { ToastHandle } from "pc-os/overlay";

export function App() {
  const [log, setLog] = createSignal("idle");
  const [actionFired, setActionFired] = createSignal(false);
  let handle: ToastHandle | null = null;

  function showToast() {
    handle?.dismiss();
    setActionFired(false);
    handle = toast({
      text: "Hello from chrome compartment",
      durationMs: 6000,
      action: {
        label: "OK",
        onAction() {
          // Called with zero args — no click Event forwarded.
          setActionFired(true);
          setLog("action fired");
        },
      },
    });
    setLog("toast shown");
  }

  function showShortToast() {
    handle?.dismiss();
    handle = toast({ text: "Short toast", durationMs: 800 });
    setLog("short toast shown");
  }

  function dismissToast() {
    handle?.dismiss();
    handle = null;
    setLog("dismissed");
  }

  return (
    <Window title="Overlay Probe" width={280} height={220}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>

        <Box
          data-probe-overlay-show
          style={{
            padding: "4px 10px", border: "1px solid rgb(var(--c-accent) / 0.6)",
            borderRadius: "3px", cursor: "var(--cursor-pointer)",
            font: "14px 'VT323', monospace",
          }}
          onClick={showToast}
        >
          <Text>Show Toast</Text>
        </Box>
        <Box
          data-probe-overlay-short
          style={{
            padding: "4px 10px", border: "1px solid rgb(var(--c-fg) / 0.5)",
            borderRadius: "3px", cursor: "var(--cursor-pointer)",
            font: "14px 'VT323', monospace",
          }}
          onClick={showShortToast}
        >
          <Text>800ms Toast</Text>
        </Box>
        <Box
          data-probe-overlay-dismiss
          style={{
            padding: "4px 10px", border: "1px solid rgb(var(--c-fg) / 0.3)",
            borderRadius: "3px", cursor: "var(--cursor-pointer)",
            font: "14px 'VT323', monospace",
          }}
          onClick={dismissToast}
        >
          <Text>Dismiss</Text>
        </Box>

        <Text data-probe-overlay-log style={{ font: "13px 'VT323', monospace" }}>
          {() => log()}
        </Text>
        <Text data-probe-action-fired style={{ font: "13px 'VT323', monospace" }}>
          {() => actionFired() ? "action: YES" : "action: no"}
        </Text>

      </Box>
    </Window>
  );
}
