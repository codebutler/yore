import { Color } from "../../../std/color.ts";
import { Radio } from "../widgets/radio.ts";
import { Box } from "../widgets/box.ts";

export function radioFixture(multipleChecked = false) {
  const root = new Box()
    .flow("column")
    .w(80)
    .h(80)
    .gap(6)
    .items("start")
    .background(Color.rgb(255, 255, 255));
  const radios = [new Radio(true), new Radio(multipleChecked), new Radio(), new Radio(true)];
  radios.forEach((radio, index) =>
    radio
      .group(index === 3 ? "fixture-radio-other" : "fixture-radio-group")
      .controlId(`radio-fixture-${String(index)}`),
  );
  root.children(radios);
  return { root, radios };
}
