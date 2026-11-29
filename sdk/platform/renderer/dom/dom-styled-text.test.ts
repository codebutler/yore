// The DOM half of a badge run: one element holding the masked glyph and the
// label, named by its spoken text. A minimal document stands in for the
// browser (the renderer only creates, styles and appends nodes here).

import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { renderStyledText } from "./dom-styled-text.ts";

class FakeStyle {
  readonly values = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
  removeProperty(name: string): void {
    this.values.delete(name);
  }
  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }
}

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly style = new FakeStyle();
  className = "";
  textContent = "";
  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  appendChild(node: FakeNode): FakeNode {
    this.children.push(node);
    return node;
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.children.splice(0, this.children.length, ...nodes);
  }
  addEventListener(): void {}
  get isConnected(): boolean {
    return false;
  }
}

class FakeDocument {
  createElement(tag: string): FakeNode {
    return new FakeNode(tag, this);
  }
  createTextNode(text: string): FakeNode {
    const node = new FakeNode("#text", this);
    node.textContent = text;
    return node;
  }
}

function all(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(all)];
}

test("a badge renders one element with the glyph's mask, the label, and the spoken name", () => {
  const document = new FakeDocument();
  const host = document.createElement("div");
  renderStyledText(host as unknown as HTMLElement, {
    text: "￼ west",
    ranges: [
      {
        start: 0,
        end: 1,
        format: {},
        icon: "shield-us",
        badge: { label: "30", spoken: "US Route 30" },
      },
    ],
    links: [],
  });
  const badges = all(host).filter((n) => n.getAttribute("data-yore-run-badge") !== null);
  expect(badges.length).toBe(1);
  const badge = requiredFixtureValue(badges[0], "expected badges[0]");
  expect(badge.getAttribute("aria-label")).toBe("US Route 30");
  expect(badge.getAttribute("role")).toBe("img");
  const inside = all(badge);
  const glyph = inside.find((n) => n.style.getPropertyValue("mask").includes("shield-us"));
  expect(glyph).toBeDefined();
  // The mask is on the glyph, never on the element holding the label.
  expect(badge.style.getPropertyValue("mask")).toBe("");
  const label = inside.find((n) => n.textContent === "30");
  expect(label).toBeDefined();
  expect(requiredFixtureValue(label, "expected label").getAttribute("aria-hidden")).toBe("true");
});
