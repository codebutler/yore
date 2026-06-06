// Playwright probe: does ONE App() mount register MULTIPLE windows, each at its
// own restored position? (P3 + P4 of the stickies port — stickies shows N note
// windows from one compartment mount, each at the x/y saved in its record.) The
// AppRoot doc says an App() may return a For/array over Windows; this proves two
// Windows from one return both register with the WM AND honor their x/y props
// (the geometry-IN restore path). Launched by id; multiwin-e2e asserts both.
import { Window, Box, Text } from "pc-ui";

export function App() {
  return [
    <Window title="MW One" width={200} height={120} x={120} y={90} instanceKey="mw-1">
      <Box data-mw="1"><Text>one</Text></Box>
    </Window>,
    <Window title="MW Two" width={200} height={120} x={420} y={260} instanceKey="mw-2">
      <Box data-mw="2"><Text>two</Text></Box>
    </Window>,
  ];
}
