import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Icon } from "./icon.ts";

test("Icon records a closed semantic composite specification", () => {
  const glyph = new Icon(
    { base: "px-folder", inside: "px-terminal", overlay: "px-sync" },
    { box: 32, icon: 24, overlay: 10 },
  );

  expect(widgetKernel(glyph).snapshot().state.content.glyph).toEqual({
    spec: { base: "px-folder", inside: "px-terminal", overlay: "px-sync" },
    metrics: { box: 32, icon: 24, overlay: 10 },
    isAlias: false,
    isShared: false,
    isSyncing: false,
  });
});

test("Icon accepts renderer-owned raster image specifications", () => {
  expect(
    widgetKernel(new Icon({ fileImg: "blob:icon" }, { box: 16, icon: 16 })).snapshot(),
  ).toMatchObject({
    state: { content: { glyph: { spec: { fileImg: "blob:icon" } } } },
  });
});

test("Icon switches between a small symbol and a composed picture", () => {
  const icon = new Icon("play");
  expect(icon.getLook()).toBe("symbol");
  expect(widgetKernel(icon).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "play" } },
  });
  icon.spec({ base: "px-folder", inside: "px-mail" }).metrics({ box: 32, icon: 24 });
  expect(widgetKernel(icon).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { glyph: { spec: { base: "px-folder", inside: "px-mail" } } } },
  });
  expect(icon.getLook()).toBe("picture");
  icon.name("pause");
  expect(widgetKernel(icon).snapshot().state.content).toMatchObject({ icon: "pause" });
  expect(widgetKernel(icon).snapshot().state.content.glyph).toBeUndefined();
});

test("Icon's designer name keeps the selected look", () => {
  const icon = new Icon("star").look("picture").iconName("folder");
  expect(icon.getLook()).toBe("picture");
  expect(icon.getIconName()).toBe("folder");
  expect(widgetKernel(icon).snapshot().state.content.glyph?.spec).toBe("px-folder");
  icon.look("symbol");
  expect(icon.getName()).toBe("folder");
});
