import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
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

/** The button going down on a row: a ListBox picks the row then (F17). */
function down(renderer: RecordingRenderer, id: string): void {
  renderer.emit({
    type: "pointer",
    id,
    phase: "down",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 4,
    clientY: 4,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  });
}

test("ListBox emits Click as a row is pressed and DblClick on the second press", () => {
  const instance = listbox.build("run", {
    ...listbox.defaultProps("List1"),
    items: "Apple\nPear",
  });
  const events: string[] = [];
  instance.on("Click", () => events.push("Click"));
  instance.on("DblClick", () => events.push("DblClick"));
  const renderer = new RecordingRenderer();
  const mounted = instance.widget.mount(renderer, null);
  try {
    const row = instance.widget.childNodes[0];
    expect(row).toBeDefined();
    down(renderer, row!.id);
    expect(events).toEqual(["Click"]);
    press(renderer, row!.id, 1);
    down(renderer, row!.id);
    press(renderer, row!.id, 2);
    expect(events).toEqual(["Click", "Click", "DblClick"]);
    expect(instance.get("selectedIndex")).toBe(0);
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
  // The picture's face takes the presses; the controls it holds sit beside it.
  const face = instance.widget.childNodes[0]!;
  try {
    expect(face.state.control.enabled).toBe(false);
    press(renderer, face.id, 1);
    press(renderer, face.id, 2);
    expect(events).toEqual([]);
    instance.set("enabled", true);
    mounted.flush();
    expect(face.state.control.enabled).toBe(true);
    press(renderer, face.id, 1);
    press(renderer, face.id, 2);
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
