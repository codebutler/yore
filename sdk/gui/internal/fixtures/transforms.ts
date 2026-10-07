import { Color } from "../../../std/color.ts";
import { Box } from "../widgets/box.ts";

export function transformFixture() {
  const root = new Box().flow("column").w(80).h(80).items("start");
  const parent = new Box()
    .flow("column")
    .w(20)
    .h(20)
    .items("start")
    .translate(20, 10)
    .scale(2)
    .transformOrigin("left", "top")
    .background(Color.rgb(0, 0, 255));
  const child = new Box()
    .flow("column")
    .w(10)
    .h(5)
    .shrink(0)
    .translate(10, 0)
    .rotate(90)
    .transformOrigin("left", "top")
    .background(Color.rgb(255, 0, 0));
  parent.child(child);
  root.child(parent);
  return { root, parent, child };
}

export const transformPoints = [
  { x: 35, y: 15, child: true, rgb: [255, 0, 0] },
  { x: 25, y: 15, child: false, rgb: [0, 0, 255] },
  { x: 45, y: 15, child: false, rgb: [0, 0, 255] },
] as const;
