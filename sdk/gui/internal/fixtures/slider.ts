import { Color } from "../../../std/color.ts";
import { Box } from "../widgets/box.ts";
import { Slider } from "../widgets/slider.ts";

export function sliderFixture() {
  const root = new Box()
    .flow("column")
    .w(160)
    .h(104)
    .gap(8)
    .items("start")
    .background(Color.rgb(255, 255, 255));
  const sliders = [0, 50, 100, 50].map((value, index) =>
    new Slider(value).controlId(`slider-fixture-${String(index)}`),
  );
  const disabledSlider = sliders[3];
  if (!disabledSlider) throw new Error("Slider fixture is missing its disabled slider");
  disabledSlider.control({ enabled: false });
  root.children(sliders);
  return { root, sliders };
}

/** The same four sliders stood up: 0, 50, 100, and a disabled 50, side by
 *  side. A separate fixture so the horizontal one's geometry stays fixed. */
export function verticalSliderFixture() {
  const root = new Box()
    .flow("row")
    .w(104)
    .h(140)
    .gap(8)
    .items("start")
    .background(Color.rgb(255, 255, 255));
  const sliders = [0, 50, 100, 50].map((value, index) =>
    new Slider(value).vertical().controlId(`vertical-slider-fixture-${String(index)}`),
  );
  const disabledSlider = sliders[3];
  if (!disabledSlider) throw new Error("Vertical slider fixture is missing its disabled slider");
  disabledSlider.control({ enabled: false });
  root.children(sliders);
  return { root, sliders };
}
