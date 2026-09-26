import { Box } from "../widgets/box.ts";

export const radialGradientCases = [
  {
    name: "circle",
    border: 0,
    shape: "circle",
    center: [50, 50],
    red: false,
    samples: [
      { x: 40, y: 20, color: [4, 4, 4] },
      { x: 60, y: 20, color: [117, 117, 117] },
      { x: 79, y: 39, color: [251, 251, 251] },
      { x: 0, y: 20, color: [225, 225, 225] },
    ],
  },
  {
    name: "ellipse-alpha",
    border: 0,
    shape: "ellipse",
    center: [25, 25],
    red: true,
    samples: [
      { x: 20, y: 10, color: [255, 3, 3] },
      { x: 60, y: 20, color: [255, 137, 137] },
    ],
  },
  {
    name: "circle-border",
    border: 2,
    shape: "circle",
    center: [50, 50],
    red: false,
    samples: [
      { x: 40, y: 20, color: [4, 4, 4] },
      { x: 60, y: 20, color: [124, 124, 124] },
      { x: 0, y: 20, color: [0, 0, 0] },
    ],
  },
] as const;

export function radialGradientFixture(entry: (typeof radialGradientCases)[number]) {
  return new Box()
    .w(80)
    .h(40)
    .border({ rgb: [0, 0, 0], opacity: 1 }, entry.border)
    .bg({ rgb: [255, 255, 255], opacity: 1 })
    .radialGradient(
      entry.shape,
      entry.center,
      entry.red
        ? [{ color: { rgb: [255, 0, 0], opacity: 1 } }, { color: { rgb: [0, 0, 255], opacity: 0 } }]
        : [
            { color: { rgb: [0, 0, 0], opacity: 1 } },
            { color: { rgb: [255, 255, 255], opacity: 1 } },
          ],
    );
}
