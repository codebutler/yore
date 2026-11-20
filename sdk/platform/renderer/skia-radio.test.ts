import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { radioFixture } from "../../gui/internal/fixtures/radio.ts";
import { Radio } from "../../gui/internal/widgets/radio.ts";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import {
  createSemanticGroupScope,
  type SemanticGroupScope,
} from "../../gui/internal/semantic-group-scope.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { WidgetHostInputSink } from "./types.ts";
const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function fixture(multipleChecked = false, direct = false, scope?: SemanticGroupScope) {
  const { root, radios } = radioFixture(multipleChecked);
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-radio.test.ts:23: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const changes: { index: number; checked: boolean }[] = [];
  radios.forEach((radio, index) => radio.onChange((checked) => changes.push({ index, checked })));
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: () => invalidations++,
  };
  const ignored = { type: "ignored" } as const;
  const inputs: WidgetHostInputSink = {
    groupNamespace: "skia-radio-test",
    event: () => ignored,
    cancelPointerGestures: () => {},
    observeFocus: () => {},
    resolveFocus: () => {},
    key: () => ({ handled: false, response: ignored, nativeDefault: "allow" }),
    wheel: () => false,
    observePointerPress: () => {},
    pointerDown: () => ({ type: "ignored" }),
    heldKeyOperations: () => [],
    button: () => ({
      handled: false,
      response: ignored,
      nativeDefault: "allow",
      effect: { type: "none" },
    }),
    beginButtonOperation: () => 1,
    beginCheckOperation: () => 1,
    check: () => ({
      handled: false,
      response: ignored,
      nativeDefault: "allow",
      effect: { type: "none" },
    }),
  };
  const mounted = direct
    ? null
    : root.mount(renderer, target, undefined, scope ? { semanticGroupScope: scope } : undefined);
  if (direct) {
    const directTree = renderer.mount(root.snapshot(), target, () => ignored, inputs);
    const initial = renderer.prepareCheckProjection(
      directTree,
      1,
      radios.map((radio) => ({
        id: radio.id,
        checked: radio.isChecked(),
        group: radio.state.control.group ?? null,
      })),
    );
    initial.commit();
    initial.publish();
    invalidations = 0;
  }
  const tree = renderer.tree(root.id);
  return {
    root,
    radios,
    changes,
    tree,
    renderer,
    invalidations: () => invalidations,
    states: () => radios.map((radio) => [radio.isChecked(), radio.state.semantics.checked]),
    click(index: number) {
      renderer.pointer(tree, { type: "down", x: 5, y: 5 + 20 * index });
      renderer.pointer(tree, { type: "up", x: 5, y: 5 + 20 * index });
    },
    pixel(index: number) {
      renderer.draw(tree);
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            image.readPixels(7, 7 + 20 * index, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-radio.test.ts:112: expected image.readPixels(7, 7 + 20 * index, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.Colo",
          ),
        );
      } finally {
        image.delete();
      }
    },
    dispose() {
      if (mounted) mounted.dispose();
      else renderer.unmount(tree);
      text.dispose();
      surface.dispose();
    },
  };
}

test("radio group selection synchronizes peers without extra change events", () => {
  const host = fixture();
  try {
    host.renderer.draw(host.tree);
    expect(host.radios[0].rect()).toMatchObject({ width: 14, height: 14 });
    host.click(1);
    expect(host.states()).toEqual([false, true, false, true].map((value) => [value, value]));
    expect(host.changes).toEqual([{ index: 1, checked: true }]);
    host.click(1);
    expect(host.changes).toHaveLength(1);
    host.radios[2].checked(true).flush();
    expect(host.states()).toEqual([false, false, true, true].map((value) => [value, value]));
    expect(host.changes).toHaveLength(1);
    host.radios[0].onClick(() => ({ type: "prevent-default" }));
    host.click(0);
    expect(host.states()).toEqual([false, false, true, true].map((value) => [value, value]));
  } finally {
    host.dispose();
  }
});

test("radio arrows wrap and skip disabled peers, and Tab leaves the group", () => {
  const host = fixture();
  try {
    host.radios[1].enabled(false).flush();
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[2].id);
    expect(host.states()).toEqual([false, false, true, true].map((value) => [value, value]));
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[0].id);
    host.renderer.key(host.tree, "Tab");
    expect(host.tree.focus).toBe(host.radios[3].id);
  } finally {
    host.dispose();
  }
});

test("radio arrow activation publishes pre-action press before one selection change", () => {
  const host = fixture();
  const pressState: Array<[boolean, boolean]> = [];
  host.radios[1].enabled(false);
  host.radios[2].onClick(() => {
    pressState.push([host.radios[0].isChecked(), host.radios[2].isChecked()]);
  });
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[2].id);
    expect(pressState).toEqual([[true, false]]);
    expect(host.changes).toEqual([{ index: 2, checked: true }]);
  } finally {
    host.dispose();
  }
});

test("prevented radio arrow activation moves focus without selection", () => {
  const host = fixture();
  host.radios[1].enabled(false);
  host.radios[2].onClick(() => ({ type: "prevent-default" }));
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[2].id);
    expect(host.radios[0].isChecked()).toBe(true);
    expect(host.radios[2].isChecked()).toBe(false);
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("radio arrow press authoring the selected peer emits no duplicate change", () => {
  const host = fixture();
  host.radios[1].enabled(false);
  host.radios[2].onClick(() => {
    host.radios[0].checked(true);
  });
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[2].id);
    expect(host.radios[0].isChecked()).toBe(true);
    expect(host.radios[2].isChecked()).toBe(false);
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("radio arrow press clearing its peer still activates the target once", () => {
  const host = fixture();
  host.radios[1].enabled(false);
  host.radios[2].onClick(() => {
    host.radios[0].checked(false);
  });
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.radios[0].isChecked()).toBe(false);
    expect(host.radios[2].isChecked()).toBe(true);
    expect(host.changes).toEqual([{ index: 2, checked: true }]);
  } finally {
    host.dispose();
  }
});

test("radio arrow press authoring an unrelated group does not cancel activation", () => {
  const host = fixture();
  host.radios[1].enabled(false);
  host.radios[2].onClick(() => {
    host.radios[3].checked(false);
  });
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.radios[2].isChecked()).toBe(true);
    expect(host.radios[3].isChecked()).toBe(false);
    expect(host.changes).toEqual([{ index: 2, checked: true }]);
  } finally {
    host.dispose();
  }
});

test("radio arrow to an already selected destination publishes press without change", () => {
  const host = fixture();
  let presses = 0;
  host.radios[0].checked(false);
  host.radios[1].checked(true).onClick(() => {
    presses++;
    expect(host.radios[1].isChecked()).toBe(true);
  });
  host.root.flush();
  try {
    host.radios[0].focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(host.tree.focus).toBe(host.radios[1].id);
    expect(presses).toBe(1);
    expect(host.radios.slice(0, 3).map((radio) => radio.isChecked())).toEqual([false, true, false]);
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("initial radio exclusivity synchronizes widget and renderer state during mount", () => {
  const host = fixture(true);
  try {
    expect(host.states()).toEqual([false, true, false, true].map((value) => [value, value]));
    expect(host.tree.scene.get(host.radios[0].id).state.semantics.checked).toBe(false);
    expect(host.changes).toHaveLength(0);
  } finally {
    host.dispose();
  }
});

test("two real Skia roots share an explicit radio scope and empty groups remain singleton", () => {
  const scope = createSemanticGroupScope();
  const first = fixture(false, false, scope);
  const second = fixture(false, false, scope);
  try {
    expect(first.radios[0].isChecked()).toBe(false);
    expect(second.radios[0].isChecked()).toBe(true);
    first.click(1);
    expect(first.radios[1].isChecked()).toBe(true);
    expect(second.radios[0].isChecked()).toBe(false);

    first.radios[0].group("").checked(true).flush();
    second.radios[1].group("").checked(true).flush();
    expect(first.radios[0].isChecked()).toBe(true);
    expect(second.radios[1].isChecked()).toBe(true);
  } finally {
    second.dispose();
    first.dispose();
  }
});

test("an incoming checked radio wins when inserted before a selected peer", () => {
  const host = fixture();
  try {
    expect(host.root.childNodes).toEqual(host.radios);
    const incoming = new Radio(true).group("fixture-radio-group");
    host.root.insert(incoming, 0).flush();
    expect(host.root.childNodes[0]).toBe(incoming);
    expect(incoming.isChecked()).toBe(true);
    expect(host.radios.slice(0, 3).every((radio) => !radio.isChecked())).toBe(true);
    expect(host.tree.scene.get(incoming.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a checked radio subtree inserted before a selected peer remains preferred", () => {
  const host = fixture();
  try {
    const firstIncoming = new Radio(true).group("fixture-radio-group");
    const incoming = new Radio(true).group("fixture-radio-group");
    const subtree = new Box().flow("column").append(firstIncoming).append(incoming);
    host.root.insert(subtree, 0).flush();
    expect(host.root.childNodes[0]).toBe(subtree);
    expect(firstIncoming.isChecked()).toBe(false);
    expect(incoming.isChecked()).toBe(true);
    expect(host.radios.slice(0, 3).every((radio) => !radio.isChecked())).toBe(true);
    expect(host.radios[3].isChecked()).toBe(true);
    expect(host.tree.scene.get(incoming.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(host.tree.scene.get(firstIncoming.id).state).toMatchObject({
      control: { checked: false, group: "fixture-radio-group" },
      semantics: { checked: false },
    });
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a checked radio reparented before a selected peer remains the incoming winner", () => {
  const scope = createSemanticGroupScope();
  const source = fixture(false, false, scope);
  const destination = fixture(false, false, scope);
  try {
    const incoming = source.radios[1].checked(true);
    incoming.flush();
    expect(incoming.isChecked()).toBe(true);
    destination.root.children([incoming, ...destination.radios]).flush();
    expect(incoming.isChecked()).toBe(true);
    expect(destination.radios.slice(0, 3).every((radio) => !radio.isChecked())).toBe(true);
    expect(destination.tree.scene.get(incoming.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
  } finally {
    destination.dispose();
    source.dispose();
  }
});

test("a checked radio adopted from a default scope wins over the destination incumbent", () => {
  const source = fixture();
  const destination = fixture();
  try {
    const incoming = source.radios[1].checked(true);
    incoming.flush();
    expect(destination.radios[0].isChecked()).toBe(true);
    expect(destination.root.childNodes).toEqual(destination.radios);
    destination.root.insert(incoming, 0).flush();
    expect(destination.root.childNodes[0]).toBe(incoming);
    expect(incoming.isChecked()).toBe(true);
    expect(destination.radios.slice(0, 3).every((radio) => !radio.isChecked())).toBe(true);
    expect(destination.tree.scene.get(incoming.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(destination.changes).toEqual([]);
  } finally {
    destination.dispose();
    source.dispose();
  }
});

test("same-root reorder preserves the existing selected radio without change", () => {
  const host = fixture();
  try {
    host.radios[2].checked(true).flush();
    host.root.insert(host.radios[2], 0).flush();
    expect(host.root.childNodes[0]).toBe(host.radios[2]);
    expect(host.radios.slice(0, 3).map((radio) => radio.isChecked())).toEqual([false, false, true]);
    expect(host.tree.scene.get(host.radios[2].id).state).toMatchObject({
      control: { checked: true },
      semantics: { checked: true },
    });
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a checkbox group string never joins a radio peer set", () => {
  class GroupedCheckbox extends Checkbox {
    group(value: string): this {
      return this.control({ group: value });
    }
  }
  const host = fixture();
  try {
    const checkbox = new GroupedCheckbox(undefined, true).group("fixture-radio-group");
    host.root.children([...host.radios, checkbox]).flush();
    host.click(1);
    expect(checkbox.isChecked()).toBe(true);
    expect(host.radios[1].isChecked()).toBe(true);
  } finally {
    host.dispose();
  }
});

test("reparenting the pressed radio suppresses activation", () => {
  const host = fixture();
  try {
    const destination = new Box().flow("column");
    host.root.append(destination).flush();
    host.radios[1].onClick(() => {
      destination.append(host.radios[1]);
    });
    host.click(1);
    expect(host.radios[1].parent).toBe(destination);
    expect(host.radios[1].isChecked()).toBe(false);
    expect(host.changes).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("inserting an unrelated sibling during press preserves activation", () => {
  const host = fixture();
  try {
    host.radios[1].onClick(() => {
      host.root.append(new Radio().group("unrelated"));
    });
    host.click(1);
    expect(host.radios[1].isChecked()).toBe(true);
    expect(host.changes).toEqual([{ index: 1, checked: true }]);
  } finally {
    host.dispose();
  }
});

test("detach and same-position reinsert rejects the old pointer operation", () => {
  const host = fixture();
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 25, pointerId: 31 });
    const children = [...host.root.childNodes];
    host.root.remove(host.radios[1]);
    host.root.children(children);
    host.root.flush();
    host.renderer.pointer(host.tree, { type: "up", x: 5, y: 25, pointerId: 31 });
    expect(host.radios[1].isChecked()).toBe(false);
    expect(host.changes).toEqual([]);
    host.click(1);
    expect(host.radios[1].isChecked()).toBe(true);
    expect(host.changes).toEqual([{ index: 1, checked: true }]);
  } finally {
    host.dispose();
  }
});

test("radio marks repaint with selection and remain visible when checked and disabled", () => {
  const host = fixture();
  try {
    expect(host.pixel(0)).toEqual([...themePalette("light").accent.rgb, 255]);
    expect(host.pixel(1)).toEqual([...themePalette("light").input.rgb, 255]);
    host.click(1);
    expect(host.pixel(0)).toEqual([...themePalette("light").input.rgb, 255]);
    expect(host.pixel(1)).toEqual([...themePalette("light").accent.rgb, 255]);
    host.radios[1].enabled(false).flush();
    // A disabled radio dims as a whole (widget-defaults DEFAULT_DISABLED), but
    // its checked mark stays: dimmer than the accent, still unlike an empty one.
    const disabled = host.pixel(1);
    expect(disabled).not.toEqual([...themePalette("light").accent.rgb, 255]);
    expect(disabled).not.toEqual(host.pixel(0));
  } finally {
    host.dispose();
  }
});

test("prepared check projection commits and rolls back checked, group, and ARIA together", () => {
  const host = fixture(false, true);
  try {
    const [first, second] = host.radios;
    const revision = host.tree.checkProjectionIssuedRevision + 1;
    const projection = host.renderer.prepareCheckProjection(host.tree, revision, [
      { id: first.id, checked: false, group: "next" },
      { id: second.id, checked: true, group: "next" },
    ]);
    expect(host.tree.scene.get(first.id).state.control.checked).toBe(true);
    projection.commit();
    expect(host.invalidations()).toBe(0);
    expect(host.tree.scene.get(first.id).state).toMatchObject({
      control: { checked: false, group: "next" },
      semantics: { checked: false },
    });
    expect(host.tree.scene.get(second.id).state).toMatchObject({
      control: { checked: true, group: "next" },
      semantics: { checked: true },
    });
    projection.rollback();
    expect(host.tree.scene.get(first.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(host.tree.scene.get(second.id).state).toMatchObject({
      control: { checked: false, group: "fixture-radio-group" },
      semantics: { checked: false },
    });
  } finally {
    host.dispose();
  }
});

test("check projection invalidates only after the coordinator publishes", () => {
  const host = fixture(false, true);
  try {
    const first = host.radios[0];
    const revision = host.tree.checkProjectionIssuedRevision + 1;
    const projection = host.renderer.prepareCheckProjection(host.tree, revision, [
      { id: first.id, checked: false, group: null },
    ]);
    projection.commit();
    expect(host.invalidations()).toBe(0);
    projection.publish();
    expect(host.invalidations()).toBe(1);
    expect(() => {
      projection.rollback();
    }).toThrow("cannot roll back");
  } finally {
    host.dispose();
  }
});

test("empty check projection advances revision without invalidating", () => {
  const host = fixture(false, true);
  try {
    const revision = host.tree.checkProjectionIssuedRevision + 1;
    const projection = host.renderer.prepareCheckProjection(host.tree, revision, []);
    projection.commit();
    projection.publish();
    expect(host.tree.checkProjectionRevision).toBe(revision);
    expect(host.invalidations()).toBe(0);
  } finally {
    host.dispose();
  }
});

test("prepared check projection rejects stale revisions and detached lifetimes", () => {
  const host = fixture(false, true);
  const first = host.radios[0];
  const revision = host.tree.checkProjectionIssuedRevision + 1;
  const projection = host.renderer.prepareCheckProjection(host.tree, revision, [
    { id: first.id, checked: false, group: null },
  ]);
  projection.commit();
  expect(() =>
    host.renderer.prepareCheckProjection(host.tree, revision, [
      { id: first.id, checked: true, group: null },
    ]),
  ).toThrow("revision must advance");
  host.dispose();
  expect(() => {
    projection.rollback();
  }).toThrow("unmounted");
});

test("coordinator can roll back a partially failed check projection commit", () => {
  const host = fixture(false, true);
  try {
    const first = host.radios[0];
    const priorRevision = host.tree.checkProjectionRevision;
    const revision = host.tree.checkProjectionIssuedRevision + 1;
    const projection = host.renderer.prepareCheckProjection(host.tree, revision, [
      { id: first.id, checked: false, group: "replacement" },
    ]);
    const apply = host.tree.scene.apply.bind(host.tree.scene);
    host.tree.scene.apply = (patches) => {
      apply(patches.slice(0, 1));
      throw new Error("scripted projection failure");
    };
    expect(() => {
      projection.commit();
    }).toThrow("scripted projection failure");
    host.tree.scene.apply = apply;
    projection.rollback();
    projection.rollback();
    expect(host.tree.scene.get(first.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(host.tree.checkProjectionRevision).toBe(priorRevision);
  } finally {
    host.dispose();
  }
});

test("superseded prepared projections cannot commit or revive through rollback", () => {
  const host = fixture(false, true);
  try {
    const first = host.radios[0];
    const revision = host.tree.checkProjectionIssuedRevision + 1;
    const older = host.renderer.prepareCheckProjection(host.tree, revision, [
      { id: first.id, checked: false, group: null },
    ]);
    const newer = host.renderer.prepareCheckProjection(host.tree, revision + 1, [
      { id: first.id, checked: false, group: "newer" },
    ]);
    expect(() => {
      older.commit();
    }).toThrow("superseded");
    newer.commit();
    newer.rollback();
    expect(() => {
      older.rollback();
    }).toThrow("superseded");
    expect(host.tree.scene.get(first.id).state.control.group).toBe("fixture-radio-group");
  } finally {
    host.dispose();
  }
});

test("ordinary snapshots preserve accepted checks and isolate fresh check children", () => {
  const host = fixture(false, true);
  try {
    const first = host.radios[0];
    const stale = first.snapshot();
    const fresh = new Radio(true).group("fixture-radio-group");
    host.renderer.apply(host.tree, [
      {
        type: "children",
        id: host.root.id,
        children: [
          {
            ...stale,
            state: {
              ...stale.state,
              control: { ...stale.state.control, checked: false, group: "stale" },
              semantics: { ...stale.state.semantics, checked: false },
            },
          },
          ...host.radios.slice(1).map((radio) => radio.snapshot()),
          fresh.snapshot(),
        ],
      },
    ]);
    expect(host.tree.scene.get(first.id).state).toMatchObject({
      control: { checked: true, group: "fixture-radio-group" },
      semantics: { checked: true },
    });
    expect(host.tree.scene.get(fresh.id).state).toMatchObject({
      control: { checked: false, group: undefined },
      semantics: { checked: false },
    });
  } finally {
    host.dispose();
  }
});
