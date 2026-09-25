import { Box } from "../widgets/box.ts";
import type { ShadowState } from "../../../platform/renderer/types.ts";

export const insetShadowCases = [
  {
    name: "offset",
    tolerance: 0,
    blur: 0,
    spread: 0,
    stacked: false,
    samples: [
      { x: 3, y: 10, color: [255, 0, 0] },
      { x: 10, y: 3, color: [255, 0, 0] },
      { x: 10, y: 10, color: [255, 255, 255] },
      { x: 0, y: 10, color: [0, 0, 0] },
    ],
  },
  {
    name: "spread",
    tolerance: 0,
    blur: 0,
    spread: 2,
    stacked: false,
    samples: [
      { x: 6, y: 10, color: [255, 0, 0] },
      { x: 10, y: 5, color: [255, 0, 0] },
      { x: 10, y: 10, color: [255, 255, 255] },
    ],
  },
  {
    name: "stacked",
    tolerance: 0,
    blur: 0,
    spread: 0,
    stacked: true,
    samples: [
      { x: 3, y: 3, color: [255, 0, 0] },
      { x: 10, y: 5, color: [0, 0, 255] },
      { x: 10, y: 10, color: [255, 255, 255] },
    ],
  },
  {
    name: "blur",
    tolerance: 10,
    blur: 6,
    spread: 0,
    stacked: false,
    samples: [
      { x: 0, y: 10, color: [0, 0, 0] },
      { x: 3, y: 12, color: [255, 80, 80] },
      { x: 6, y: 12, color: [255, 177, 177] },
      { x: 10, y: 12, color: [255, 247, 247] },
    ],
  },
] as const;

export function insetShadowFixture(entry: (typeof insetShadowCases)[number]) {
  const shadows: ShadowState[] = [
    {
      offsetX: 3,
      offsetY: 2,
      blur: entry.blur,
      spread: entry.spread,
      color: { rgb: [255, 0, 0], opacity: 1 },
      inset: true,
    },
  ];
  if (entry.stacked)
    shadows.push({
      offsetX: 0,
      offsetY: 4,
      blur: 0,
      spread: 0,
      color: { rgb: [0, 0, 255], opacity: 1 },
      inset: true,
    });
  return new Box()
    .w(40)
    .h(24)
    .bg({ rgb: [255, 255, 255], opacity: 1 })
    .border({ rgb: [0, 0, 0], opacity: 1 }, 2)
    .shadows(shadows);
}
