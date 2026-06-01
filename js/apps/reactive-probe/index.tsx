// Reactivity probe (NOT a shipping app) — determines empirically whether the
// inert-spec renderer propagates Solid signal changes to the DOM. sucrase does
// NO Solid reactive-compile transform, so reactivity depends on (a) passing
// accessor FUNCTIONS as children and (b) the renderer wiring those reactively
// (r.insert / effect) rather than calling them once. The count Label takes a
// function child `() => "count:" + n()`; the button increments the signal.
// reactive-e2e.mjs reads the count, clicks, and re-reads: if it changes, reactive
// DOM works; if it stays, the renderer is eager (a foundation gap to fix).
import { Window, Label, Button, createSignal } from "pc-ui";

export function App() {
  const [n, setN] = createSignal(0);
  return (
    <Window title="Reactive" width={240} height={140}>
      <Label>{() => `count:${n()}`}</Label>
      <Button onClick={() => setN(n() + 1)}>inc</Button>
    </Window>
  );
}
