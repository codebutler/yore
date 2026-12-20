// A worker app whose window draws a Canvas in a painter worker of its own,
// for the app-worker tests: the canvas's frames, its size and the desktop's
// colour scheme must reach that worker across the app worker's boundary.
// (Disk Usage was this test's subject until it became a Wrench app.)

import type { AppFactoryContext } from "../../../apps.ts";
import { toolkitApp } from "../../../windows/toolkit-app.ts";
import { Canvas, Text } from "../../../../gui/toolkit.ts";
import { canvasPainterWorker } from "../../../../gui/canvas-surface.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "painter-fixture",
      title: "Painter Fixture",
      label: "Painter Fixture",
      singleton: true,
      minimized: true,
      width: 400,
      height: 300,
    },
    (win) => {
      const canvas = new Canvas().grow().minH(0).minW(0);
      const worker = canvasPainterWorker(
        canvas,
        new URL("./painter-app-worker.fixture.ts", import.meta.url),
      );
      worker.post({ rings: 3 });
      canvas.refresh();
      win.flexCol().fill().child(new Text("Painter ready")).child(canvas);
      return { worker };
    },
  );
}
