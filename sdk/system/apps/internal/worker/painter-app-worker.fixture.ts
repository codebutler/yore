// The painter program painter-app.fixture.ts names: it clears its canvas.

import { workerCanvas } from "../../../../gui/drawing-worker.ts";
import { Color } from "../../../../std/color.ts";

workerCanvas().onPaint(({ painter }) => {
  painter.clear(Color.window);
});
