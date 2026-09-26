import { Radio } from "../widgets/radio.ts";
import { Column } from "../widgets/column.ts";

export function radioFixture(multipleChecked = false) {
  const root = new Column()
    .w(80)
    .h(80)
    .gap(6)
    .items("start")
    .bg({ rgb: [255, 255, 255], opacity: 1 });
  const radios = [new Radio(true), new Radio(multipleChecked), new Radio(), new Radio(true)];
  radios.forEach((radio, index) =>
    radio
      .group(index === 3 ? "fixture-radio-other" : "fixture-radio-group")
      .controlId(`radio-fixture-${index}`),
  );
  root.children(radios);
  return { root, radios };
}
