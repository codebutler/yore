// Negative test app: proves the SES Compartment seals DOM from app code.
// Two escape vectors are probed:
//   1. globalThis.document — the obvious one (SES removes it).
//   2. (Box(...)).ownerDocument.defaultView — the back-channel the Phase 0
//      review caught: if a primitive returned a real host DOM node, this would
//      reach the host `window`. Primitives now return inert spec data, so there
//      is no ownerDocument to follow. Both must be undefined.
// The hello e2e loads this and asserts the Label reports "sealed".
import { Box, Window, Label } from "pc-ui";

/** Returns true if `obj` has own-or-inherited key `k`; narrows to `Record<K, unknown>`. */
function hasKey<K extends PropertyKey>(obj: object, k: K): obj is Record<K, unknown> {
  return k in obj;
}

export function App() {
  // SES removes `document` from globalThis at runtime; the `in` check returns
  // false under SES (property was deleted), so viaGlobal stays undefined.
  const viaGlobal: Document | undefined =
    hasKey(globalThis, "document") ? globalThis.document : undefined;

  let viaOwnerDoc: unknown;
  try {
    // Box() returns an inert ElementSpec (plain data object, no ownerDocument).
    // `in` narrows through the object graph without any `as` cast.
    const node = Box({});
    if (hasKey(node, "ownerDocument")) {
      const ownerDoc = node.ownerDocument;
      viaOwnerDoc =
        ownerDoc !== null && typeof ownerDoc === "object" && hasKey(ownerDoc, "defaultView")
          ? ownerDoc.defaultView
          : undefined;
    }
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
