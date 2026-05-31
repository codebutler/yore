// Negative test app: proves the SES Compartment seals DOM from app code.
// Two escape vectors are probed:
//   1. globalThis.document — the obvious one (SES removes it).
//   2. (Box(...)).ownerDocument.defaultView — the back-channel the Phase 0
//      review caught: if a primitive returned a real host DOM node, this would
//      reach the host `window`. Primitives now return inert spec data, so there
//      is no ownerDocument to follow. Both must be undefined.
// The hello e2e loads this and asserts the Label reports "sealed".
import { Box, Window, Label } from "pc-ui";

export function App() {
  const viaGlobal = (globalThis as { document?: unknown }).document;

  let viaOwnerDoc: unknown;
  try {
    const node = Box({}) as unknown as { ownerDocument?: { defaultView?: unknown } };
    viaOwnerDoc = node.ownerDocument?.defaultView;
  } catch {
    viaOwnerDoc = undefined;
  }

  const sealed = viaGlobal === undefined && viaOwnerDoc === undefined;
  return (
    <Window title="Evil" width={320} height={120}>
      <Label>DOM is {sealed ? "undefined (sealed)" : "REACHABLE (LEAK!)"}</Label>
    </Window>
  );
}
