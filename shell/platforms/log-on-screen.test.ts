// Laid out by the engine of Skia's renderers: what the system says can be read
// however short it is, and leaves the field on the screen however long.
import { expect, test } from "bun:test";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { RetainedScene } from "../../sdk/platform/renderer/retained-scene.ts";
import {
  SceneLayout,
  type SceneLayoutEnvironment,
} from "../../sdk/platform/renderer/scene-layout.ts";
import { signal } from "../../sdk/std/signal.ts";
import { logOnName, logOnNote, logOnQuestion, logOnRow } from "./log-on-screen.ts";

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
    return { width: Math.min(room, all), height: 20 * Math.max(1, Math.ceil(all / room)) };
  },
};

function heights(said: string, asked: string, user: string) {
  const field = new Box().h(24).grow().minW(0);
  const name = logOnName().text(user);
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
    field: 24,
    note: 26,
  });
  const most = heights(long, long, "a".repeat(56));
  expect(most).toMatchObject({ question: 160, field: 24, note: 160 });
  expect(most.nameRight).toBeLessThanOrEqual(390);
});
