import { required as requireFixture } from "../../std/testing/required.ts";
import { checkboxFixture } from "../../gui/internal/fixtures/checkbox.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Radio } from "../../gui/internal/widgets/radio.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaTree, SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function fixture(reducedMotion = true, radio = false) {
  let time = 0;
  const root = radio ? new Radio() : new Checkbox();
  const surface = requireFixture(
    kit.MakeSurface(40, 40),
    "skia-checkbox.test.ts:18: expected kit.MakeSurface(40, 40)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    clock: { now: () => time },
    reducedMotion,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 40,
        viewportHeight: 40,
        containingWidth: 40,
        containingHeight: 40,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  return {
    root,
    tree,
    mounted,
    renderer,
    target,
    setTime(value: number) {
      time = value;
    },
    click() {
      renderer.pointer(tree, { type: "down", x: 5, y: 5 });
      renderer.pointer(tree, { type: "up", x: 5, y: 5 });
    },
    key(kind: "down" | "up", key = " ", repeat = false) {
      return renderer.keySample(tree, {
        kind,
        key,
        code: key === " " ? "Space" : key,
        repeat,
        composing: false,
        modifiers: { shift: false, ctrl: false, alt: false, meta: false },
      });
    },
    pixels() {
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            image.readPixels(0, 0, {
              width: 14,
              height: 14,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-checkbox.test.ts:72: expected image.readPixels(0, 0, { width: 14, height: 14, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB",
          ),
        );
      } finally {
        image.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Checkbox pointer leave preserves its active operation through re-entry and release", () => {
  const host = fixture();
  const changes: boolean[] = [];
  host.root.onChange((checked) => changes.push(checked));
  try {
    expect(host.renderer.requestFocus(host.tree, { id: host.root.id, focusVisible: true })).toBe(
      "confirmed",
    );
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 27 });
    const operation = host.tree.checkPointerOperations.get(27);
    expect(operation?.id).toBe(host.root.id);
    expect(host.renderer.pointerLeave(host.tree, 28)).toBe(false);
    expect(host.renderer.pointerLeave(host.tree, 27)).toBe(true);
    expect(host.tree.checkPointerOperations.get(27)).toBe(operation);
    expect(host.tree.focus).toBe(host.root.id);
    expect(host.root.isChecked()).toBe(false);
    host.renderer.pointer(host.tree, { type: "move", x: 5, y: 5, pointerId: 27 });
    expect(host.tree.hover).toBe(host.root.id);
    host.renderer.pointer(host.tree, { type: "up", x: 5, y: 5, pointerId: 27 });
    expect(changes).toEqual([true]);
    expect(host.tree.checkPointerOperations.has(27)).toBe(false);
  } finally {
    host.dispose();
  }
});

test("a partial Skia mount failure releases its tree and preserves existing roots", () => {
  const host = fixture();
  const second = new Checkbox();
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const syncImages = SkiaTree.prototype.syncImages;
  try {
    SkiaTree.prototype.syncImages = function () {
      throw new Error("scripted mount failure");
    };
    expect(() => second.mount(host.renderer, host.target)).toThrow("scripted mount failure");
    expect(() => host.renderer.tree(second.id)).toThrow(
      `No Skia tree mounted for ${String(second.id)}`,
    );
    expect(host.renderer.tree(host.root.id)).toBe(host.tree);
    expect(host.tree.stopped).toBe(false);
  } finally {
    SkiaTree.prototype.syncImages = syncImages;
    host.dispose();
  }
});

test("checkbox pointer activation updates retained state and semantics without a change subscription", () => {
  const host = fixture();
  try {
    host.click();
    expect(host.root.isChecked()).toBe(true);
    expect(host.root.state.semantics.checked).toBe(true);
    expect(host.tree.scene.get(host.root.id).state.control.checked).toBe(true);
    host.click();
    expect(host.root.isChecked()).toBe(false);
    host.root.enabled(false).flush();
    host.click();
    expect(host.root.isChecked()).toBe(false);
  } finally {
    host.dispose();
  }
});

test("checkbox Space activates on release, while Enter and cancelled clicks do not toggle", () => {
  const host = fixture();
  const changes: boolean[] = [];
  host.root.onChange((value) => changes.push(value));
  try {
    host.root.focus();
    host.key("down");
    host.key("down", " ", true);
    expect(host.root.isChecked()).toBe(false);
    host.key("up");
    expect(changes).toEqual([true]);
    host.key("down", "Enter");
    host.key("up", "Enter");
    expect(changes).toEqual([true]);
    host.root.onClick(() => ({ type: "prevent-default" }));
    host.click();
    expect(changes).toEqual([true]);
    expect(host.root.isChecked()).toBe(true);
    expect(host.tree.scene.get(host.root.id).state.control.checked).toBe(true);
  } finally {
    host.dispose();
  }
});

test("programmatic activation retires held Space but a held pointer remains live", () => {
  const host = fixture();
  const changes: boolean[] = [];
  host.root.onChange((checked) => changes.push(checked));
  try {
    host.root.focus();
    host.key("down");
    host.root.activate();
    host.key("up");
    expect(changes).toEqual([true]);
    expect(host.root.isChecked()).toBe(true);

    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 12 });
    host.root.activate();
    host.renderer.pointer(host.tree, { type: "up", x: 5, y: 5, pointerId: 12 });
    expect(changes).toEqual([true, false, true]);
    expect(host.root.isChecked()).toBe(true);
  } finally {
    host.dispose();
  }
});

test("nested self activation during press preserves one outer activation", () => {
  const host = fixture();
  const presses: boolean[] = [];
  const changes: boolean[] = [];
  host.root
    .onClick(() => {
      presses.push(host.root.isChecked());
      host.root.activate();
    })
    .onChange((checked) => changes.push(checked));
  try {
    host.root.activate();
    expect(presses).toEqual([false]);
    expect(changes).toEqual([true]);
    expect(host.root.isChecked()).toBe(true);
  } finally {
    host.dispose();
  }
});

test("primary pointer focus enables a following Space activation", () => {
  const host = fixture();
  try {
    host.click();
    expect(host.tree.focus).toBe(host.root.id);
    host.key("down");
    host.key("up");
    expect(host.root.isChecked()).toBe(false);
  } finally {
    host.dispose();
  }
});

test("pointer default response controls focus without cancelling release activation", () => {
  for (const [response, focused] of [
    [{ type: "prevent-default" } as const, false],
    [{ type: "stop-propagation" } as const, true],
  ] as const) {
    const host = fixture();
    host.root.onPointerEvent((event) => (event.phase === "down" ? response : { type: "ignored" }));
    try {
      host.click();
      expect(host.tree.focus === host.root.id).toBe(focused);
      expect(host.root.isChecked()).toBe(true);
    } finally {
      host.dispose();
    }
  }
});

test("right, middle, and secondary-touch pointers do not activate checks", () => {
  const host = fixture();
  const phases: string[] = [];
  host.root.onPointerEvent((event) => {
    phases.push(event.phase);
  });
  try {
    for (const sample of [
      { pointerId: 41, button: 2, pointerType: "mouse" as const, primary: true },
      { pointerId: 42, button: 1, pointerType: "mouse" as const, primary: true },
      { pointerId: 43, button: 0, pointerType: "touch" as const, primary: false },
    ]) {
      host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, ...sample });
      host.renderer.pointer(host.tree, { type: "up", x: 5, y: 5, ...sample });
    }
    expect(host.root.isChecked()).toBe(false);
    expect(host.tree.focus).toBeNull();
    expect(phases).toEqual(["enter", "down", "up", "down", "up", "down", "up"]);
  } finally {
    host.dispose();
  }
});

test("checkbox intrinsic chrome is 14px and checked updates repaint its mark", () => {
  const host = fixture();
  try {
    const unchecked = host.pixels();
    expect(host.root.rect()).toMatchObject({ width: 14, height: 14 });
    host.click();
    expect(host.pixels()).not.toEqual(unchecked);
    host.click();
    expect(host.pixels()).toEqual(unchecked);
    host.root.enabled(false).flush();
    expect(host.pixels()).not.toEqual(unchecked);
  } finally {
    host.dispose();
  }
});

test("radio mark scales in and out on the host clock", () => {
  const host = fixture(false, true);
  try {
    const unchecked = host.pixels();
    host.click();
    const start = host.pixels();
    host.setTime(30);
    const middle = host.pixels();
    host.setTime(60);
    const end = host.pixels();
    expect(start).not.toEqual(unchecked); // checked border changes immediately
    expect(middle).not.toEqual(start);
    expect(end).not.toEqual(middle);
    expect(host.tree.painter.animating).toBeFalse();
    host.root.checked(false).flush();
    host.setTime(90);
    const reverseMiddle = host.pixels();
    host.setTime(120);
    expect(host.pixels()).not.toEqual(reverseMiddle);
    host.setTime(180);
    host.pixels();
    expect(host.tree.painter.animating).toBeFalse();
  } finally {
    host.dispose();
  }
});

test("labeled checkbox reserves chrome and gap before the text", async () => {
  const { root, bare, label } = checkboxFixture();
  const surface = requireFixture(
    kit.MakeSurface(120, 48),
    "skia-checkbox.test.ts:317: expected kit.MakeSurface(120, 48)",
  );
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 120,
        viewportHeight: 48,
        containingWidth: 120,
        containingHeight: 48,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  try {
    renderer.draw(tree);
    expect(bare.rect()).toMatchObject({ left: 0, top: 0, width: 14, height: 14 });
    expect(label.rect()).toMatchObject({ left: 0, top: 20, height: 18 });
    expect(label.rect().width).toBeCloseTo(14 + 6 + 33.6, 3);
    expect(tree.layout.get(label.id).textRect?.left).toBe(20);
    renderer.pointer(tree, { type: "down", x: 35, y: 25 });
    renderer.pointer(tree, { type: "up", x: 35, y: 25 });
    expect(label.isChecked()).toBe(true);
    expect(label.state.semantics.checked).toBe(true);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("checked semantics are synchronized before change capture handlers", () => {
  const host = fixture();
  let observed = false,
    bubbled = false;
  host.root.onChangeEvent(() => {
    observed = host.root.isChecked() && host.root.state.semantics.checked === true;
    return { type: "stop-propagation" };
  }, "capture");
  host.root.onChange(() => {
    bubbled = true;
  });
  try {
    host.click();
    expect(observed).toBe(true);
    expect(bubbled).toBe(false);
    expect(host.root.state.semantics.checked).toBe(true);
  } finally {
    host.dispose();
  }
});
