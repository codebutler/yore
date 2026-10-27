import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { Color } from "../../sdk/std/color.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "skia-small-damage-probe",
      title: "Small Damage Probe",
      singleton: true,
      width: 320,
      height: 260,
    },
    (window) => {
      const cells = Array.from({ length: 24 }, (_, i) =>
        new Box()
          .w(22)
          .h(22)
          .m(4)
          .flexNone()
          .background(Color.rgb(50 + (i % 6) * 20, 100, 180)),
      );
      window.child(new Box().flexRow().wrap().children(cells));
      return { dispose: () => cells.forEach((cell) => cell.dispose()) };
    },
    { onQuit: (value) => value.dispose() },
  );
}
