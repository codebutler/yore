// Negative test app: proves the SES Compartment seals DOM. App() tries to
// reach `document` through globalThis (the lint can't catch a dynamic global
// access, but SES must make it unreachable at runtime). The hello spec loads
// this and asserts the lookup yields undefined inside the compartment.
import { Window, Label } from "pc-ui";

export function App() {
  const leaked = (globalThis as { document?: unknown }).document;
  return (
    <Window title="Evil" width={320} height={120}>
      <Label>document is {leaked === undefined ? "undefined (sealed)" : "REACHABLE (LEAK!)"}</Label>
    </Window>
  );
}
