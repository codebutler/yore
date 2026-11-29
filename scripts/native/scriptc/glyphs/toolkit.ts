import { toolkitApp, type ToolkitAppContext } from "../../../../sdk/system/windows/toolkit.ts";
import { Box } from "../../../../sdk/gui/box.ts";
import { Input } from "../../../../sdk/gui/input.ts";
import { Button } from "../../../../sdk/gui/button.ts";
import { Text } from "../../../../sdk/gui/text.ts";

export function createToolkit(context: ToolkitAppContext) {
  return toolkitApp(
    context,
    { app: "toolkit", title: "Native toolkit", singleton: true, width: 640, height: 540 },
    (win) => {
      const field = new Input().value("Native toolkit");
      const result = new Text("Ready");
      win.child(
        new Box()
          .flow("column")
          .padX(20)
          .padY(20)
          .gap(12)
          .children([
            field,
            new Button("Apply").onClick(() => {
              result.text(field.getValue());
            }),
            result,
          ]),
      );
      return { field, result };
    },
  );
}
