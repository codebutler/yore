import { Color } from "../../../std/color.ts";
import { Checkbox } from "../widgets/checkbox.ts";
import { Box } from "../widgets/box.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

export function checkboxFixture() {
  const root = widgetKernel(
    new Box()
      .flow("column")
      .w(120)
      .h(48)
      .gap(6)
      .items("start")
      .background(Color.rgb(255, 255, 255)),
  ).paint({
    typography: {
      family: "ui",
      size: 14,
      letterSpacing: 0,
      lineHeight: { unit: "px", value: 18 },
    },
  });
  const bare = new Checkbox().controlId("bare-checkbox-fixture");
  const label = new Checkbox("Choice").controlId("label-checkbox-fixture");
  root.children([bare, label]);
  return { root, bare, label };
}
