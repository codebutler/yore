import { Checkbox } from "../widgets/checkbox.ts";
import { Column } from "../widgets/column.ts";

export function checkboxFixture() {
  const root = new Column()
    .w(120)
    .h(48)
    .gap(6)
    .items("start")
    .bg({ rgb: [255, 255, 255], opacity: 1 })
    .paint({
      typography: {
        family: "mono",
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
