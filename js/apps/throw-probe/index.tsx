// Negative test app for the Solid ErrorBoundary (spec §"Sandbox failure modes"
// row 3). Its App() builds fine, then a createEffect throws on the FIRST run of
// the reactive system — i.e. AFTER the synchronous build pass. With no error
// boundary that throw escapes the app's Solid root as an uncaught error and can
// crash the shared host instance; with the boundary it must render the in-window
// BrokenAppFrame ("Something went wrong") and leave other windows alone.
import { Window, Label } from "pc-ui";
import { createEffect } from "solid";

export function App() {
  createEffect(() => {
    throw new Error("boom from a reactive effect");
  });
  return (
    <Window title="Throw Probe" width={320} height={120}>
      <Label>this text should be replaced by the error frame</Label>
    </Window>
  );
}
