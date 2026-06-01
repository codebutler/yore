// console-probe (NOT a shipping app) — verifies the SES compartment exposes a
// safe `console` (sandbox-host appConsole). App code calling console.* must NOT
// throw (it did before: globals were {} → "Cannot read properties of undefined")
// and the message must reach the host console, app-id prefixed. console-e2e.mjs
// asserts the window mounts (no BrokenAppFrame) and the host console received it.
import { Window, Label } from "pc-ui";

export function App() {
  console.log("hi from app", 42);
  console.warn("a warning");
  return (
    <Window title="Console" width={240} height={120}>
      <Label>console ok</Label>
    </Window>
  );
}
