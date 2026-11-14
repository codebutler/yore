// A menu is as wide as its longest row, under Yoga (Skia, native) as in the
// browser: the engine's rows go through the real scene layout here.
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../test-environment.ts";
import { openMenu } from "../menu.ts";
import { Menu } from "./menu-tree.ts";
import { RetainedScene } from "../../platform/renderer/retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "../../platform/renderer/scene-layout.ts";

const CHAR = 7;
const LINE = 14;
const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 1280,
    viewportHeight: 600,
    containingWidth: 1280,
    containingHeight: 600,
    fontSize: LINE,
    characterWidth: CHAR,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: LINE },
  // Wraps at spaces when given less than the text's own width.
  measureText: (text, style, width) => {
    const natural = text.length * CHAR;
    if (style.nowrap || width == null || width >= natural) return { width: natural, height: LINE };
    let lines = 1;
    let line = 0;
    let widest = 0;
    for (const word of text.split(" ")) {
      const w = word.length * CHAR;
      if (line && line + CHAR + w > width) {
        lines++;
        widest = Math.max(widest, line);
        line = w;
      } else line += line ? CHAR + w : w;
    }
    return { width: Math.max(widest, line), height: lines * LINE };
  },
};

test("a menu's long rows stay on one line and the menu hugs them", async () => {
  const host = recordingEnvironment(1280);
  const layout = new SceneLayout();
  try {
    const long = "Sharing Settings…";
    openMenu(
      {
        menu: new Menu().replaceItems([
          new Menu("Sharing").header(),
          new Menu("Remote Desktop").indicator("check"),
          new Menu(long),
        ]),
        x: 600,
        y: 500,
      },
      host.environment,
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    host.scheduler.flush();
    const scene = new RetainedScene(
      requiredFixtureValue(
        host.renderer.mounts.at(-1),
        "a menu's long rows stay on one line and the menu hugs them requires host.renderer.mounts.at(-1)",
      ).root,
    );
    for (const batch of host.renderer.batches) scene.apply(batch);
    layout.flush(scene, environment);
    const texts: { text: string; width: number; height: number }[] = [];
    scene.walk((node) => {
      const text = node.state.content.text;
      if (typeof text !== "string") return;
      const { width, height } = layout.get(node.id).rect;
      texts.push({ text, width, height });
    });
    const label = texts.find((t) => t.text === long);
    expect(label).toEqual({ text: long, width: long.length * CHAR, height: LINE });
    expect(texts.find((t) => t.text === "Remote Desktop")?.height).toBe(LINE);
  } finally {
    layout.dispose();
    host.environment.dispose();
  }
});
