// The cords' painter (F16 § 8.2): the Design tab's cords layer is a Canvas
// drawn in this module worker. The view posts each shown cord's anchors
// (in the layer's frame) and state; the worker hangs each one in its
// catenary (cords-geometry.ts) and paints it — accent at rest, the danger
// colour on a static cycle, the warning colour when an IDE run reported the
// binding failed — with a dot at each end. F16.8 adds the rope physics,
// sleep and wake, pulses and the connect drag; this is the still picture.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, Path } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { catenary, type Point } from "./cords-geometry.ts";

/** What the view posts: every cord to draw, in the canvas's pixels. */
export interface CordsMessage {
  readonly cords: readonly {
    readonly id: string;
    readonly from: Point;
    readonly to: Point;
    readonly state: "rest" | "cycle" | "failed";
    readonly twoWay: boolean;
  }[];
}

const STROKE = {
  rest: new Paint().stroke(2).color(Color.accent).antialias(),
  cycle: new Paint().stroke(2).color(Color.danger).antialias(),
  failed: new Paint().stroke(2).color(Color.warning).antialias(),
};
const DOT = {
  rest: new Paint().fill().color(Color.accent).antialias(),
  cycle: new Paint().fill().color(Color.danger).antialias(),
  failed: new Paint().fill().color(Color.warning).antialias(),
};
/** A two-way cord's second, fainter line, so ↔ reads at a glance. */
const TWO_WAY = new Paint().stroke(5).color(Color.accent).alpha(0.18).antialias();

let cords: {
  readonly state: CordsMessage["cords"][number]["state"];
  readonly twoWay: boolean;
  readonly points: Point[];
}[] = [];

workerCanvas()
  .onMessage((data) => {
    const message = data as unknown as CordsMessage;
    cords = (message.cords ?? []).map((c) => ({
      state: c.state,
      twoWay: c.twoWay,
      points: catenary(c.from, c.to),
    }));
  })
  .onPaint(({ painter }) => {
    painter.clear(Color.transparent);
    for (const cord of cords) {
      const path = new Path();
      cord.points.forEach((p, i) => (i === 0 ? path.moveTo(p.x, p.y) : path.lineTo(p.x, p.y)));
      if (cord.twoWay) painter.drawPath(path, TWO_WAY);
      painter.drawPath(path, STROKE[cord.state]);
      const a = cord.points[0]!;
      const b = cord.points[cord.points.length - 1]!;
      painter.drawCircle(a.x, a.y, 3, DOT[cord.state]);
      painter.drawCircle(b.x, b.y, 3, DOT[cord.state]);
    }
  });
