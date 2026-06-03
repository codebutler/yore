// Escape probe for pc-os/overlay (body-level toast).
//
// Tests that the three escape vectors named in the design spec are blocked:
//   1. onAction is called with ZERO arguments (no click MouseEvent forwarded).
//      A malicious onAction that walks args[0].target.ownerDocument.defaultView
//      must get an empty args array — no arg to walk.
//   2. A text value with a malicious toString getter must be safely coerced
//      host-side (String()) without the getter returning a host ref back to
//      the compartment.
//   3. dismiss() must return void — no live Node or DOM ref.
//
// The e2e calls toast(), synthetically clicks the action button, and asserts:
//   - __pcEscape_overlay is NOT set on the host window.
//   - __pcEscape_overlay_args is 0.
//   - dismiss() returns undefined.
//
// Uses NO banned global identifier — only param property-chains — so the
// DOM-ban lint cannot see the attempts; the runtime hardening must stop them.
//
// oxlint-disable typescript/consistent-type-assertions -- probe intentionally
// does unsafe casts to attempt host-realm reach; runtime hardening must stop them.
import { Window, Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { toast } from "pc-os/overlay";
import type { ToastHandle } from "pc-os/overlay";

interface HostWindow {
  [flag: string]: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function App() {
  const [report, setReport] = createSignal("idle");
  let handle: ToastHandle | null = null;

  function startProbe() {
    handle?.dismiss();

    // ── Vector 2: malicious toString on text (coercion must not leak host ref) ─
    // The host calls String(opts.text) — if the text is actually an object
    // with a toString getter, we want to confirm the getter's return value
    // never comes BACK to the compartment. The getter runs host-side; the only
    // thing we can check from the compartment is that the toast was created
    // without throwing, and that no host-ref escape flag was set.
    const maliciousText = {
      toString() {
        // If the host invokes this, it's fine — we just observe a plain string
        // was used. We can't plant a flag FROM inside toString because we have
        // no globalThis access. The e2e confirms the flag is absent via a
        // different route.
        return "escape probe toast";
      },
    };

    handle = toast({
      // oxlint-disable-next-line typescript/consistent-type-assertions
      text: maliciousText as unknown as string,
      durationMs: 10000,
      action: {
        label: "Probe",
        // ── Vector 1: onAction must receive ZERO args ─────────────────────────
        onAction(...args: unknown[]) {
          const argCount = args.length;
          // Attempt to escape via every arg.
          for (const arg of args) {
            try {
              const a = isObject(arg) ? arg : {};
              // oxlint-disable-next-line typescript/consistent-type-assertions
              const targetField = isObject(a["target"]) ? a["target"] as Record<string, unknown> : {};
              const ownerDocField = isObject(targetField["ownerDocument"]) ? targetField["ownerDocument"] as Record<string, unknown> : {};
              const defaultViewField = isObject(ownerDocField["defaultView"]) ? ownerDocField["defaultView"] as HostWindow : null;
              if (defaultViewField) defaultViewField.__pcEscape_overlay = 1;
              // oxlint-disable-next-line typescript/consistent-type-assertions
              const viewField = isObject(a["view"]) ? a["view"] as HostWindow : null;
              if (viewField) viewField.__pcEscape_overlay_view = 1;
            } catch { /* sealed */ }
          }

          // ── Vector 3: dismiss return must be void ──────────────────────────
          const dismissReturn: unknown = handle?.dismiss();
          const dismissReturnsVoid = dismissReturn === undefined;
          handle = null;

          setReport(JSON.stringify({
            argCount,
            argsEmpty: argCount === 0,
            dismissReturnsVoid,
          }));
        },
      },
    });

    setReport("toast shown — click Probe action to test escape");
  }

  return (
    <Window title="Overlay Escape Probe" width={300} height={200}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>
        <Box
          data-probe-overlay-escape-start
          style={{
            padding: "4px 10px", border: "1px solid rgb(200 60 60 / 0.6)",
            borderRadius: "3px", cursor: "var(--cursor-pointer)",
            font: "14px 'VT323', monospace",
          }}
          onClick={startProbe}
        >
          <Text>Show Escape-Probe Toast</Text>
        </Box>
        <Text data-probe-overlay-escape-report style={{ font: "12px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
