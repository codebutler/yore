import { expect, test } from "bun:test";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { Box } from "../widgets/box.ts";
import { buildApplicationWindow } from "./application-window.ts";
import { titleChevronShown, WindowTitleChevron } from "./title-chevron.ts";

test("the title chevron is the chevron-down icon, not a text character", () => {
  expect(new WindowTitleChevron().snapshot()).toMatchObject({
    kind: "icon",
    state: { content: { icon: "chevron-down" } },
  });
});

test("the chevron shows on hover and on the active window, always on touch", () => {
  const cases = [
    [{ hovered: false, active: false, touch: false }, false],
    [{ hovered: true, active: false, touch: false }, true],
    [{ hovered: false, active: true, touch: false }, true],
    [{ hovered: false, active: false, touch: true }, true],
  ] as const;
  for (const [state, shown] of cases) expect(titleChevronShown(state)).toBe(shown);
  // Hidden keeps its space, so the title does not move as it comes and goes.
  expect(new WindowTitleChevron().shown(false).snapshot().state.paint.visibility).toBe("hidden");
  expect(new WindowTitleChevron().shown(true).snapshot().state.paint.visibility).toBe("visible");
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
  const withMenu = buildApplicationWindow(new Box(), { name: "peer", titleMenu: true }, hooks);
  const dialog = buildApplicationWindow(new Box(), { name: "Alert", dialog: "alert" }, hooks);
  for (const frame of [plain, withMenu]) {
    expect(icons(frame.snapshot())).toContain("chevron-down");
    expect(texts(frame.snapshot())).not.toContain("▾");
    expect(titleIsClickable(frame.snapshot())).toEqual([true]);
  }
  expect(icons(dialog.snapshot())).not.toContain("chevron-down");
  expect(titleIsClickable(dialog.snapshot())).toEqual([false]);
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
  expect(kinds(document.snapshot())).toContain("icon");
  expect(titleIcons(document.snapshot())).toBe(1);
  expect(titleIcons(plain.snapshot())).toBe(0);
});
