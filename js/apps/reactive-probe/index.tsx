// Reactivity probe (NOT a shipping app) — see scripts/visual/reactive-e2e.mjs.
// The real app shape: a Window with a signal-bound Label + an increment Button.
// REACTIVE means the renderer propagates Solid signal changes to the DOM.
import { Window, Label, Button } from "pc-ui";
import { createSignal } from "solid";

export function App() {
  const [n, setN] = createSignal(0);
  return (
    <Window title="Reactive" width={240} height={140}>
      <Label>{() => `count:${n()}`}</Label>
      <Button onClick={() => setN(n() + 1)}>inc</Button>
    </Window>
  );
}
