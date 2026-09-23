import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../../sdk/gui/widget-kernel.ts";
import { image } from "./image.ts";
import { listbox } from "./listbox.ts";
import { picturebox } from "./picturebox.ts";

const bounds = { left: 0, top: 0, right: 40, bottom: 16, width: 40, height: 16 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function press(renderer: RecordingRenderer, id: string, clickCount: number): void {
  renderer.emit({
    type: "press",
    id,
    button: 0,
    clientX: 4,
    clientY: 4,
    clickCount,
    bounds,
    modifiers,
  });
}

test("ListBox emits Click on a row and DblClick on the second press", () => {
  const instance = listbox.build("run", {
    ...listbox.defaultProps("List1"),
    list: "Apple\nPear",
  });
  const events: string[] = [];
  instance.on("Click", () => events.push("Click"));
  instance.on("DblClick", () => events.push("DblClick"));
  const renderer = new RecordingRenderer();
  const mounted = instance.widget.mount(renderer, null);
  try {
    const row = instance.widget.childNodes[0];
    expect(row).toBeDefined();
    press(renderer, row!.id, 1);
    press(renderer, row!.id, 2);
    expect(events).toEqual(["Click", "Click", "DblClick"]);
    expect(instance.get("listIndex")).toBe(0);
  } finally {
    mounted.dispose();
  }
});

test("a disabled PictureBox takes no Click or DblClick; enabling it does", () => {
  const instance = picturebox.build("run", {
    ...picturebox.defaultProps("Picture1"),
    enabled: false,
  });
  const events: string[] = [];
  instance.on("Click", () => events.push("Click"));
  instance.on("DblClick", () => events.push("DblClick"));
  const renderer = new RecordingRenderer();
  const mounted = instance.widget.mount(renderer, null);
  try {
    expect(instance.widget.state.semantics.inert).toBe(true);
    press(renderer, instance.widget.id, 1);
    press(renderer, instance.widget.id, 2);
    expect(events).toEqual([]);
    instance.set("enabled", true);
    mounted.flush();
    expect(instance.widget.state.semantics.inert).toBe(false);
    press(renderer, instance.widget.id, 1);
    press(renderer, instance.widget.id, 2);
    expect(events).toEqual(["Click", "Click", "DblClick"]);
  } finally {
    mounted.dispose();
  }
});

test("Image emits Click and DblClick", () => {
  const instance = image.build("run", image.defaultProps("Image1"));
  const events: string[] = [];
  instance.on("Click", () => events.push("Click"));
  instance.on("DblClick", () => events.push("DblClick"));
  const renderer = new RecordingRenderer();
  const mounted = instance.widget.mount(renderer, null);
  try {
    press(renderer, instance.widget.id, 1);
    press(renderer, instance.widget.id, 2);
    expect(events).toEqual(["Click", "Click", "DblClick"]);
  } finally {
    mounted.dispose();
  }
});
