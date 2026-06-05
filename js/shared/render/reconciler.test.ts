import { test, expect } from "bun:test";
import { createReconciler, type ReactiveOps } from "./reconciler.ts";
import type { NodeOps } from "/js/platform/contract/renderer.ts";
import type { ElementSpec } from "/js/ui/primitives.ts";

// The swap-test (F1/F8): the reconciler is parameterized over NodeOps<N>, so a
// STUB NodeOps<FakeNode> renders the inert scene into a plain object tree with
// ZERO DOM access. This is the structural proof that realize() is backend-
// agnostic — the DOM-ness lives entirely in the injected ops, not the reconciler.

interface FakeNode {
  kind: "el" | "text";
  tag?: string;
  text?: string;
  cls?: string;
  specApplied: boolean;
  children: FakeNode[];
}

function makeStubOps(): { ops: NodeOps<FakeNode>; reactive: ReactiveOps<FakeNode> } {
  const ops: NodeOps<FakeNode> = {
    createElement: (tag) => ({ kind: "el", tag, specApplied: false, children: [] }),
    createText: (value) => ({ kind: "text", text: value, specApplied: false, children: [] }),
    setClass: (node, cls) => { node.cls = cls; },
    appendChild: (parent, child) => { parent.children.push(child); },
    applyElementSpec: (node) => { node.specApplied = true; },
  };
  const reactive: ReactiveOps<FakeNode> = {
    // Static-scene test: no function children are exercised here, so insert
    // never fires. createRoot runs its body synchronously (matching Solid).
    insert: () => {},
    createRoot: (fn) => fn(() => {}),
  };
  return { ops, reactive };
}

// A fake style scope: returns a deterministic class from the style keys, so we
// can assert the reconciler resolved style:{} through the scope (not the DOM).
const fakeScope = (s: object): string => "cls-" + Object.keys(s).join("-");

const el = (kind: string, props: Partial<ElementSpec>, ...children: unknown[]): ElementSpec =>
  // oxlint-disable-next-line typescript/consistent-type-assertions
  ({ _pcui: "el", kind, children, ...props }) as ElementSpec;

test("realize materializes a static scene through a stub NodeOps (no DOM)", () => {
  const { ops, reactive } = makeStubOps();
  const r = createReconciler<FakeNode>(ops, reactive);

  const spec = el("div", { style: { color: "red" } }, "hello", el("span", {}, "x"));
  const node = r.realize(spec, fakeScope);

  expect(node.kind).toBe("el");
  expect(node.tag).toBe("div");
  // style:{} resolved through the injected scope, not emotion/DOM.
  expect(node.cls).toBe("cls-color");
  expect(node.specApplied).toBe(true);
  // children: a text node "hello" + a <span> with its own text child.
  expect(node.children.length).toBe(2);
  expect(node.children[0]).toMatchObject({ kind: "text", text: "hello" });
  expect(node.children[1]).toMatchObject({ kind: "el", tag: "span" });
  expect(node.children[1].children[0]).toMatchObject({ kind: "text", text: "x" });
});

test("realize renders a denied tag inert (as a div) through the stub", () => {
  const { ops, reactive } = makeStubOps();
  const r = createReconciler<FakeNode>(ops, reactive);
  const node = r.realize(el("script", {}, "alert(1)"), fakeScope);
  expect(node.tag).toBe("div");
});

test("realize maps a bare leaf to a text node", () => {
  const { ops, reactive } = makeStubOps();
  const r = createReconciler<FakeNode>(ops, reactive);
  const node = r.realize("just text", fakeScope);
  expect(node).toMatchObject({ kind: "text", text: "just text" });
});

test("realize resolves a thunk spec (Solid lazy children getter)", () => {
  const { ops, reactive } = makeStubOps();
  const r = createReconciler<FakeNode>(ops, reactive);
  const node = r.realize(() => el("p", {}, "lazy"), fakeScope);
  expect(node).toMatchObject({ kind: "el", tag: "p" });
  expect(node.children[0]).toMatchObject({ kind: "text", text: "lazy" });
});
