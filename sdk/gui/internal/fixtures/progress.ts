import { Color } from "../../../std/color.ts";
import { Box } from "../widgets/box.ts";
import { Progress } from "../widgets/progress.ts";

export function progressFixture() {
  const root = new Box()
    .flow("column")
    .w(160)
    .h(80)
    .gap(6)
    .items("start")
    .background(Color.rgb(255, 255, 255));
  const bars = [new Progress(0), new Progress(50), new Progress(100), new Progress(50).chunky()];
  bars.forEach((bar, index) => bar.controlId(`progress-fixture-${String(index)}`));
  root.children(bars);
  return { root, bars };
}
