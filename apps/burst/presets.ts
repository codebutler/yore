// Classic Macromedia Fireworks-inspired built-in preset styles.
// Pure data — applied non-destructively onto any selection in one click,
// showcasing live bevels, glows, inner/drop shadows, and gradients.

import type { BurstStyle } from "./burst-types.ts";

export const PRESET_STYLES: readonly BurstStyle[] = [
  {
    name: "Aqua Gel",
    fill: {
      type: "linear",
      angle: 90,
      stops: [
        { offset: 0, color: "#7cc8ff" },
        { offset: 1, color: "#1464c8" },
      ],
    },
    stroke: {
      color: "#0c3d7a",
      width: 1,
      align: "inside",
      cap: "round",
      join: "round",
      dash: null,
    },
    effects: [
      { type: "bevel", mode: "inner", depth: 5, soft: 2, angle: 135 },
      { type: "shadow", color: "#000000", blur: 4, dx: 0, dy: 2 },
    ],
  },
  {
    name: "Chrome Bevel",
    fill: {
      type: "linear",
      angle: 90,
      stops: [
        { offset: 0, color: "#f4f7fa" },
        { offset: 0.5, color: "#b6c2cf" },
        { offset: 1, color: "#7e8c9c" },
      ],
    },
    stroke: { color: "#4a5564", width: 1, align: "center", cap: "butt", join: "miter", dash: null },
    effects: [
      { type: "bevel", mode: "inner", depth: 4, soft: 1, angle: 135 },
      { type: "shadow", color: "#000000", blur: 3, dx: 2, dy: 2 },
    ],
  },
  {
    name: "Sunset Pill",
    fill: {
      type: "linear",
      angle: 135,
      stops: [
        { offset: 0, color: "#ff9a3c" },
        { offset: 1, color: "#d92b6b" },
      ],
    },
    stroke: {
      color: "#ffffff",
      width: 2,
      align: "inside",
      cap: "round",
      join: "round",
      dash: null,
    },
    effects: [
      { type: "bevel", mode: "inner", depth: 3, soft: 2, angle: 135 },
      { type: "shadow", color: "#4a0e24", blur: 5, dx: 0, dy: 3 },
    ],
  },
  {
    name: "Neon Cyber",
    fill: { type: "solid", color: "#141829" },
    stroke: {
      color: "#00f0ff",
      width: 2,
      align: "center",
      cap: "round",
      join: "round",
      dash: null,
    },
    effects: [{ type: "glow", color: "#00e5ff", blur: 6 }],
  },
  {
    name: "Pressed Inset",
    fill: { type: "solid", color: "#cfd6df" },
    stroke: { color: "#808b99", width: 1, align: "inside", cap: "butt", join: "miter", dash: null },
    effects: [{ type: "bevel", mode: "inset", depth: 4, soft: 1, angle: 135 }],
  },
  {
    name: "Retro Badge",
    fill: {
      type: "radial",
      stops: [
        { offset: 0, color: "#ffe45e" },
        { offset: 1, color: "#ff7b00" },
      ],
    },
    stroke: {
      color: "#8c2d00",
      width: 2,
      align: "outside",
      cap: "round",
      join: "round",
      dash: null,
    },
    effects: [
      { type: "bevel", mode: "outer", depth: 3, soft: 1, angle: 135 },
      { type: "shadow", color: "#000000", blur: 4, dx: 2, dy: 3 },
    ],
  },
  {
    name: "Pixel Ink",
    fill: { type: "solid", color: "#ffffff" },
    stroke: {
      color: "#111111",
      width: 2,
      align: "outside",
      cap: "square",
      join: "miter",
      dash: null,
    },
    effects: [{ type: "shadow", color: "#111111", blur: 0, dx: 3, dy: 3 }],
  },
];
