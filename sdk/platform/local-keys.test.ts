import { required as requireFixture } from "../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { keyContextFromPath } from "./browser-key-input.ts";
import {
  interactionKeyIsLocal,
  localKeysAttribute,
  localKeysAttributeAllows,
} from "./local-keys.ts";

test("a keyboard control with no key list claims every key", () => {
  expect(interactionKeyIsLocal({ keyboard: true }, "o")).toBe(true);
  expect(interactionKeyIsLocal({ keyboard: true }, "Delete")).toBe(true);
  expect(interactionKeyIsLocal({}, "ArrowUp")).toBe(false);
  expect(interactionKeyIsLocal({ localKeys: ["o"] }, "o")).toBe(false);
});

test("a control that lists its keys claims only those", () => {
  const palette = { keyboard: true, localKeys: ["ArrowLeft", "ArrowRight", " "] };
  expect(interactionKeyIsLocal(palette, "ArrowRight")).toBe(true);
  expect(interactionKeyIsLocal(palette, " ")).toBe(true);
  expect(interactionKeyIsLocal(palette, "o")).toBe(false);
  expect(interactionKeyIsLocal(palette, "Delete")).toBe(false);
});

test("the attribute carries the list: absent, every key, or a JSON list", () => {
  expect(localKeysAttribute({})).toBeNull();
  expect(localKeysAttribute({ keyboard: true })).toBe("");
  const value = requireFixture(
    localKeysAttribute({ keyboard: true, localKeys: ["ArrowUp", " "] }),
    'local-keys.test.ts:27: expected localKeysAttribute({ keyboard: true, localKeys: ["ArrowUp", " "] })',
  );
  expect(localKeysAttributeAllows(value, "ArrowUp")).toBe(true);
  expect(localKeysAttributeAllows(value, " ")).toBe(true);
  expect(localKeysAttributeAllows(value, "o")).toBe(false);
  expect(localKeysAttributeAllows("", "o")).toBe(true);
  expect(localKeysAttributeAllows("not json", "o")).toBe(true);
});

class FakeElement {
  readonly tagName = "BUTTON";
  readonly isContentEditable = false;
  constructor(private readonly attributes: Record<string, string>) {}
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
}

const globals = globalThis as { Element?: unknown; HTMLElement?: unknown };
const original = { Element: globals.Element, HTMLElement: globals.HTMLElement };
afterEach(() => {
  globals.Element = original.Element;
  globals.HTMLElement = original.HTMLElement;
});

test("a key press is local only for the keys the focused control's attribute names", () => {
  globals.Element = FakeElement;
  globals.HTMLElement = FakeElement;
  const cell = new FakeElement({ "data-yore-local-keys": '["ArrowRight"," "]' });
  const list = new FakeElement({ "data-yore-local-keys": "" });
  const context = (target: object, key: string) =>
    keyContextFromPath({ key, target } as unknown as KeyboardEvent, [target]).inLocalControl;
  expect(context(cell, "ArrowRight")).toBe(true);
  expect(context(cell, "o")).toBe(false);
  expect(context(cell, "Delete")).toBe(false);
  expect(context(list, "o")).toBe(true);
  expect(context(new FakeElement({}), "ArrowRight")).toBe(false);
});
