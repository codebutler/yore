import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { Box } from "../widgets/box.ts";
import { buildApplicationWindow } from "./application-window.ts";
import { titleChevronShown, WindowTitleChevron } from "./title-chevron.ts";

test("the title chevron is the chevron-down icon, not a text character", () => {
  expect(widgetKernel(new WindowTitleChevron()).snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "chevron-down" } },
  });
});

test("the chevron shows on hover, while the palette is open, and always on touch", () => {
  const cases = [
    [{ hovered: false, touch: false, paletteOpen: false }, false],
    [{ hovered: true, touch: false, paletteOpen: false }, true],
    [{ hovered: false, touch: true, paletteOpen: false }, true],
    [{ hovered: false, touch: false, paletteOpen: true }, true],
  ] as const;
  for (const [state, shown] of cases) expect(titleChevronShown(state)).toBe(shown);
  const plain = new WindowTitleChevron();
  expect(widgetKernel(plain).snapshot().state.layout.hidden).toBe(true);
  expect(widgetKernel(plain.shown(true)).snapshot().state.layout.hidden).toBe(false);
});

function texts(snapshot: RenderSnapshot): string[] {
  const found: string[] = [];
  const text = snapshot.state.content.text;
  if (typeof text === "string") found.push(text);
  for (const child of snapshot.children) found.push(...texts(child));
  return found;
}

function icons(snapshot: RenderSnapshot): string[] {
  const found: string[] = [];
  const icon = snapshot.state.content.icon;
  if (typeof icon === "string") found.push(icon);
  for (const child of snapshot.children) found.push(...icons(child));
  return found;
}

function kinds(snapshot: RenderSnapshot): string[] {
  return [snapshot.kind, ...snapshot.children.flatMap(kinds)];
}

function titleIsClickable(snapshot: RenderSnapshot): boolean[] {
  const found: boolean[] = [];
  if (snapshot.kind === "window-title") found.push(snapshot.state.content.documentTitle === true);
  for (const child of snapshot.children) found.push(...titleIsClickable(child));
  return found;
}

const hooks = { publishState() {} };

test("every app window's title is pressable with a chevron; a dialog's is plain", () => {
  const plain = buildApplicationWindow(new Box(), { name: "plain" }, hooks);
  const dialog = buildApplicationWindow(new Box(), { name: "Alert", dialog: "alert" }, hooks);
  expect(icons(widgetKernel(plain).snapshot())).toContain("chevron-down");
  expect(texts(widgetKernel(plain).snapshot())).not.toContain("▾");
  expect(titleIsClickable(widgetKernel(plain).snapshot())).toEqual([true]);
  expect(icons(widgetKernel(dialog).snapshot())).not.toContain("chevron-down");
  expect(titleIsClickable(widgetKernel(dialog).snapshot())).toEqual([false]);
});

test("a document window shows its icon; a plain window does not", () => {
  const document = buildApplicationWindow(
    new Box(),
    { name: "notes.txt", document: true, documentIcon: "px-file" },
    hooks,
  );
  const plain = buildApplicationWindow(new Box(), { name: "Calc" }, hooks);
  // (The chevron is an icon too: the document icon is the one marked as such.)
  const titleIcons = (snapshot: RenderSnapshot): number =>
    (snapshot.state.content.windowTitleIcon === true ? 1 : 0) +
    snapshot.children.reduce((sum, child) => sum + titleIcons(child), 0);
  expect(kinds(widgetKernel(document).snapshot())).toContain("icon");
  expect(titleIcons(widgetKernel(document).snapshot())).toBe(1);
  expect(titleIcons(widgetKernel(plain).snapshot())).toBe(0);
});
