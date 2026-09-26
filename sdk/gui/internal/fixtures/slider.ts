import { Column } from "../widgets/column.ts";
import { Slider } from "../widgets/slider.ts";

export function sliderFixture() {
  const root = new Column()
    .w(160)
    .h(104)
    .gap(8)
    .items("start")
    .bg({ rgb: [255, 255, 255], opacity: 1 });
  const sliders = [0, 50, 100, 50].map((value, index) =>
    new Slider(value).controlId(`slider-fixture-${index}`),
  );
  sliders[3].control({ enabled: false });
  root.children(sliders);
  return { root, sliders };
}
