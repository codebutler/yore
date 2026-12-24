// Laid out by the engine of Skia's renderers: what the system says can be read
// however short it is, and leaves the field on the screen however long.
import { expect, test } from "bun:test";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { Box, Input, Select } from "../../sdk/gui/toolkit.ts";
import { RetainedScene } from "../../sdk/platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../sdk/platform/renderer/scene-layout.ts";
import { signal } from "../../sdk/std/signal.ts";
import {
  LOG_ON_HEIGHT,
  logOnField,
  logOnFrame,
  logOnName,
  logOnNote,
  logOnPlace,
  logOnQuestion,
  logOnRow,
} from "./log-on-screen.ts";

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 800,
    viewportHeight: 600,
    containingWidth: 800,
    containingHeight: 600,
    fontSize: 16,
    characterWidth: 8,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 16 },
  intrinsicText: (text, style) => ({
    minWidth: (style.nowrap ? text.length : 1) * 8,
    maxWidth: text.length * 8,
  }),
  measureText: (text, style, width) => {
    const all = text.length * 8;
    const room = style.nowrap ? all : (width ?? all);
    const { lineHeight } = style;
    const line = typeof lineHeight === "object" && lineHeight.unit === "px" ? lineHeight.value : 20;
    return { width: Math.min(room, all), height: line * Math.max(1, Math.ceil(all / room)) };
  },
};

function heights(said: string, asked: string, user: string) {
  const field = logOnFrame();
  const name = logOnName(user);
  const rows = [
    logOnRow("User name:", name),
    ...logOnQuestion(signal({ text: asked }), field),
    logOnNote(signal({ text: said, error: true })),
  ];
  const root = new Box().flexCol().w(390).children(rows);
  const layout = new SceneLayout();
  try {
    layout.flush(new RetainedScene(widgetKernel(root).snapshot()), environment);
    const rect = (id: number) => layout.get(id).rect;
    return {
      question: rect(rows[1]?.id ?? 0).height,
      note: rect(rows[3]?.id ?? 0).height,
      field: rect(field.id).height,
      nameRight: rect(name.id).right,
    };
  } finally {
    layout.dispose();
  }
}

test("a line has its height, and pages of them have an end", () => {
  const long = "word ".repeat(2000);
  const few = "Enter the code of the key in your hand, then touch it: ";
  expect(heights("That password is not right.", few, "ada")).toMatchObject({
    question: 40,
    field: 26,
    note: 26,
  });
  const most = heights(long, long, "a".repeat(56));
  expect(most).toMatchObject({ question: 160, field: 26, note: 160 });
  expect(most.nameRight).toBeLessThanOrEqual(390);
});

test("every box of the dialog has one height and one left edge", () => {
  const boxes = [
    logOnName("ada"),
    logOnField(new Input({ bare: true }).flat()),
    logOnFrame(),
    logOnField(new Select([{ value: "ada", label: "ada" }]).value("ada")),
  ];
  const root = new Box()
    .flexCol()
    .w(390)
    .children(boxes.map((box) => logOnRow("Box:", box)));
  const layout = new SceneLayout();
  try {
    layout.flush(new RetainedScene(widgetKernel(root).snapshot()), environment);
    const rects = boxes.map((box) => layout.get(box.id).rect);
    expect(rects.map(({ height }) => height)).toEqual([26, 26, 26, 26]);
    expect(new Set(rects.map(({ left }) => left)).size).toBe(1);
    expect(new Set(rects.map(({ right }) => right)).size).toBe(1);
  } finally {
    layout.dispose();
  }
});

test("the window keeps its upper edge until a screen has no more room below", () => {
  const windowOn = (width: number, height: number, asked: string, said: string) => {
    const field = logOnFrame();
    const ok = new Box().w(72).h(26);
    const { place, dialog, fit } = logOnPlace({
      title: "Log On to Yore",
      banner: new Box().h(78),
      rows: [
        logOnRow("User name:", logOnName("ada")),
        ...logOnQuestion(signal({ text: asked }), field),
        logOnNote(signal({ text: said, error: true })),
        logOnRow("Desktop:", logOnFrame()),
        logOnRow("Keyboard:", logOnFrame()),
      ],
      buttons: [ok],
    });
    fit(width, height);
    const layout = new SceneLayout();
    try {
      layout.flush(new RetainedScene(widgetKernel(place).snapshot()), environment);
      const { top, bottom } = layout.get(dialog.id).rect;
      const inside = (id: number) => {
        const { rect } = layout.get(id);
        return rect.top >= top && rect.bottom <= Math.min(bottom, height);
      };
      return { top, height: bottom - top, seen: inside(field.id) && inside(ok.id) };
    } finally {
      layout.dispose();
    }
  };
  const long = "word ".repeat(2000);
  // With nothing to say it is in the middle.
  expect(windowOn(1280, 720, "Password:", "")).toEqual({
    top: 206,
    height: LOG_ON_HEIGHT,
    seen: true,
  });
  expect(windowOn(800, 600, "Password:", "").top).toBe(146);
  for (const [width, height, edge] of [
    [1280, 720, 206],
    [800, 600, 146],
  ] as const) {
    const few = windowOn(width, height, "Password:", "That password is not right.");
    expect(few).toMatchObject({ top: edge, seen: true });
    expect(few.height).toBeGreaterThan(LOG_ON_HEIGHT);
    const most = windowOn(width, height, long, long);
    expect(most.seen).toBe(true);
    expect(most.top).toBeGreaterThanOrEqual(0);
    expect(most.top + most.height).toBeLessThanOrEqual(height);
  }
});
