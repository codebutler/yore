import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  skiaDesktopBackgroundAt,
  skiaKeyboardIngress,
  skiaPointerCursorAt,
} from "./skia-desktop-queries.ts";
import type { SkiaDesktopEnvironment } from "./skia-desktop-environment.ts";
import type { KeyInput, KeyDispatchResult } from "../keyboard.ts";

const sample = {
  kind: "down" as const,
  key: "a",
  code: "KeyA",
  keyCode: 65,
  location: 0,
  repeat: false,
  composing: false,
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
};

test("a key is in text exactly while a Skia editor holds focus", () => {
  let editing: { composing: boolean; caret: null; multiline: boolean } | null = null;
  const host = {
    renderer: { editingTarget: () => editing },
  } as unknown as SkiaDesktopEnvironment;
  const seen: KeyInput[] = [];
  const result: KeyDispatchResult = { nativeDefault: "allow", propagation: "continue" };
  const ingress = skiaKeyboardIngress(host, {
    dispatch: (input) => (seen.push(input), result),
    captureCancellation: () => ({ finish() {} }),
  });
  expect(ingress.dispatch(sample)).toBe(result);
  editing = { composing: false, caret: null, multiline: false };
  ingress.dispatch(sample);
  editing = { composing: false, caret: null, multiline: true };
  ingress.dispatch(sample);
  expect(seen.map((input) => [input.inText, input.inMultilineText])).toEqual([
    [false, false],
    [true, false],
    [true, true],
  ]);
  expect(seen[0]).toMatchObject({ key: "a", code: "KeyA", shift: false, ctrl: false });
});

test("a consumed key stops the event the host is delivering", () => {
  const host = {
    renderer: { editingTarget: () => null },
  } as unknown as SkiaDesktopEnvironment;
  const calls: string[] = [];
  const ingress = skiaKeyboardIngress(
    host,
    {
      dispatch(input) {
        input.consume();
        return { nativeDefault: "suppress", propagation: "stop" };
      },
      captureCancellation: () => ({ finish() {} }),
    },
    () => ({
      preventDefault: () => calls.push("preventDefault"),
      stopPropagation: () => calls.push("stopPropagation"),
    }),
  );
  ingress.dispatch(sample);
  expect(calls).toEqual(["preventDefault", "stopPropagation"]);
});

test("a right click is on the bare desktop only where the desktop surface is topmost", () => {
  const rect = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });
  type Node = { id: number; elementId?: string; recipe?: string; rect: ReturnType<typeof rect> };
  const root = (rootId: number, frame: ReturnType<typeof rect>, nodes: Node[]) => ({
    rootId,
    frame,
    nodes: [{ id: rootId, rect: frame, ...nodes[0] }, ...nodes.slice(1)],
  });
  // Topmost first, as the input roots snapshot orders them.
  const roots = [
    root(1, rect(100, 100, 300, 300), [{ id: 1, rect: rect(100, 100, 300, 300) }]),
    // A full-screen visual overlay paints above the desktop but passes input
    // through; it must not turn a bare-desktop click into "over chrome".
    root(4, rect(0, 0, 800, 600), [{ id: 4, rect: rect(0, 0, 800, 600) }]),
    root(2, rect(0, 0, 800, 600), [
      { id: 2, elementId: "yore-desktop", rect: rect(0, 0, 800, 600) },
      { id: 3, recipe: "desktop-icon", rect: rect(700, 20, 760, 80) },
    ]),
  ];
  const host = {
    inputRoots: {
      snapshot: () => ({
        roots: roots.map((r) => ({
          rootId: r.rootId,
          current: () => true,
          measure: () => ({ rect: r.frame, visible: true }),
        })),
      }),
    },
    renderer: {
      pointerHit: (tree: { rootId: number }) => tree.rootId !== 4,
      tree: (rootId: number) => {
        const r = requireFixture(
          roots.find((candidate) => candidate.rootId === rootId),
          "skia-desktop-queries.test.ts:105: expected roots.find((candidate) => candidate.rootId === rootId)",
        );
        const byId = new Map(r.nodes.map((node) => [node.id, node]));
        return {
          rootId,
          scene: {
            get: (id: number) => ({
              state: {
                content: {
                  elementId: requireFixture(
                    byId.get(id),
                    "skia-desktop-queries.test.ts:112: expected byId.get(id)",
                  ).elementId,
                },
                paint: {
                  recipe: requireFixture(
                    byId.get(id),
                    "skia-desktop-queries.test.ts:113: expected byId.get(id)",
                  ).recipe,
                },
              },
            }),
            walk: (visit: (node: { id: number; state: unknown }) => void) => {
              for (const node of r.nodes)
                visit({
                  id: node.id,
                  state: { content: { elementId: node.elementId }, paint: { recipe: node.recipe } },
                });
            },
          },
          rect: (id: number) =>
            requireFixture(byId.get(id), "skia-desktop-queries.test.ts:124: expected byId.get(id)")
              .rect,
        };
      },
    },
  } as unknown as SkiaDesktopEnvironment;
  expect(skiaDesktopBackgroundAt(host, 200, 200)).toBe(false); // a window
  expect(skiaDesktopBackgroundAt(host, 500, 400)).toBe(true); // the desktop
  expect(skiaDesktopBackgroundAt(host, 720, 50)).toBe(false); // a desktop icon
  expect(skiaDesktopBackgroundAt(host, 900, 700)).toBe(true); // nothing at all
});

test("cursor lookup passes through transparent surfaces to the hit root", () => {
  const roots = [
    { rootId: 1, hit: () => false, cursor: null },
    { rootId: 2, hit: (x: number, y: number) => x >= 100 && y >= 100, cursor: "pointer" },
    { rootId: 3, hit: () => true, cursor: "default" },
  ] as const;
  const host = {
    inputRoots: {
      snapshot: () => ({
        roots: roots.map((root) => ({
          rootId: root.rootId,
          current: () => true,
          measure: () => ({
            rect: { left: 0, top: 0, right: 800, bottom: 600 },
            visible: true,
            hit: root.hit,
          }),
        })),
      }),
    },
    renderer: {
      tree: (rootId: number) => roots.find((root) => root.rootId === rootId),
      pointerCursor: (root: (typeof roots)[number]) => root.cursor,
    },
  } as unknown as SkiaDesktopEnvironment;
  expect(skiaPointerCursorAt(host, 200, 200)).toBe("pointer");
  expect(skiaPointerCursorAt(host, 50, 50)).toBe("default");
});
