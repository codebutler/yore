// Playwright probe: onBeforeClose ABORT (driven by scripts/visual/window-e2e.mjs).
// onBeforeClose returns false the FIRST time (close aborts, window stays) and
// true thereafter (close proceeds). The e2e clicks close twice and asserts the
// window survives the first click and is gone after the second — covering the
// onBeforeClose await-then-abort branch + the synchronous in-flight guard.
import { Window, Label } from "pc-ui";

export function App() {
  let allow = false;
  // Arity ≥ 1: Solid's jsx-runtime turns a ZERO-arity function prop into a
  // reactive accessor (calling it at render), so onBeforeClose must take a param
  // to pass through verbatim — matching the real document-app hook shape and the
  // prim-probe convention.
  const onBeforeClose = (_unused?: unknown) => {
    const ok = allow;
    allow = true; // next attempt is allowed
    return ok;
  };
  return (
    <Window title="Confirm" width={240} height={120} onBeforeClose={onBeforeClose}>
      <Label>close is gated</Label>
    </Window>
  );
}
