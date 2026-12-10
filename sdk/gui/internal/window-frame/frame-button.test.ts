import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { WinButton } from "./frame-button.ts";

const kinds = ["close", "min", "max", "collapse"] as const;

test("WinButton preserves each semantic window-control state", () => {
  const widgetKinds = {
    close: "window-close",
    min: "window-minimize",
    max: "window-maximize",
    collapse: "window-collapse",
  } as const;
  const labels = {
    close: "Close",
    min: "Minimize",
    max: "Zoom",
    collapse: "Collapse",
  } as const;
  for (const kind of kinds) {
    const button = new WinButton(kind, 11);
    expect(widgetKernel(button).snapshot()).toMatchObject({
      kind: widgetKinds[kind],
      state: {
        semantics: {
          role: "button",
          label: labels[kind],
        },
        layout: {
          width: { unit: "px", value: 11 },
          height: { unit: "px", value: 11 },
          position: "relative",
          grow: 0,
          shrink: 0,
        },
        paint: {
          cursor: "pointer",
          border: {
            color: { token: "foreground", opacity: 0.7 },
            width: 1,
            pattern: "solid",
          },
          background: { token: "button" },
          foreground: { token: "foreground", opacity: 0.7 },
          states: {
            pressed: {
              background: {
                mix: [{ token: "foreground", opacity: 1 }, { token: "button" }],
                ratio: 0.1,
              },
            },
          },
        },
      },
    });
  }
});

test("paper close control is a tint of the paper's accent in each colour scheme", () => {
  expect(widgetKernel(new WinButton("close", 8, true)).snapshot().state.paint).toMatchObject({
    border: { color: { token: "accent", opacity: 0.75 } },
    background: {
      light: {
        mix: [
          { token: "accent", opacity: 1 },
          { rgb: [255, 255, 255], opacity: 1 },
        ],
        ratio: 0.18,
      },
      dark: {
        mix: [
          { token: "accent", opacity: 1 },
          { rgb: [0, 0, 0], opacity: 1 },
        ],
        ratio: 0.28,
      },
    },
  });
});
