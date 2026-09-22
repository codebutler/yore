import { expect, test } from "bun:test";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { Box } from "../../widgets/box.ts";
import { buildApplicationWindow } from "./application-window.ts";
import { WindowTitleChevron } from "./title-chevron.ts";

test("document title chevron is a semantic text-run", () => {
  expect(new WindowTitleChevron().snapshot()).toMatchObject({
    kind: "text-run",
    state: { content: { text: "▾" } },
  });
});

function texts(snapshot: RenderSnapshot): string[] {
  const found: string[] = [];
  const text = snapshot.state.content.text;
  if (typeof text === "string") found.push(text);
  for (const child of snapshot.children) found.push(...texts(child));
  return found;
}

function titleIsClickable(snapshot: RenderSnapshot): boolean[] {
  const found: boolean[] = [];
  if (snapshot.kind === "window-title") found.push(snapshot.state.content.documentTitle === true);
  for (const child of snapshot.children) found.push(...titleIsClickable(child));
  return found;
}

test("a title menu shows the disclosure chevron without document chrome", () => {
  const withMenu = buildApplicationWindow(
    new Box(),
    { name: "peer", titleMenu: true },
    { publishState() {} },
  );
  const plain = buildApplicationWindow(new Box(), { name: "plain" }, { publishState() {} });
  expect(texts(withMenu.snapshot())).toContain("▾");
  expect(texts(plain.snapshot())).not.toContain("▾");
  expect(titleIsClickable(withMenu.snapshot())).toEqual([true]);
  expect(titleIsClickable(plain.snapshot())).toEqual([false]);
});
