import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { WinButton } from "./frame-button.ts";
import { WindowTitle } from "./title.ts";
import { WindowTitleBar } from "./title-bar.ts";
import { WindowTitleIcon } from "./title-icon.ts";
import { WindowTitleLabel } from "./title-label.ts";

const press = (id: WindowTitleBar["id"], clickCount: number) => ({
  type: "press" as const,
  id,
  button: 0,
  clientX: 10,
  clientY: 10,
  clickCount,
  bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("titlebar drag cursor is grab unless the frame opts out", () => {
  expect(new WindowTitleBar().snapshot().state.paint).toMatchObject({
    cursor: "grab",
    touchAction: "none",
    states: { pressed: { cursor: "grabbing" } },
  });
  expect(new WindowTitleBar({ drag: false }).snapshot().state.paint).toMatchObject({
    cursor: "default",
    touchAction: "none",
  });
});

test("titlebar collapse double-click excludes controls and document titles semantically", () => {
  const renderer = new RecordingRenderer();
  const bar = new WindowTitleBar();
  const ordinaryLabel = new WindowTitleLabel("Ordinary");
  const ordinary = new WindowTitle().child(ordinaryLabel);
  const close = new WinButton("close", 11);
  const maximize = new WinButton("max", 11);
  const documentLabel = new WindowTitleLabel("Document");
  const documentIcon = new WindowTitleIcon("file-text");
  const document = new WindowTitle().documentTitle().child(documentIcon).child(documentLabel);
  let collapses = 0;
  bar
    .child(close)
    .child(maximize)
    .child(ordinary)
    .child(document)
    .onCollapseDoubleClick(() => collapses++)
    .mount(renderer, "window");

  renderer.emit(press(ordinaryLabel.id, 1));
  renderer.emit(press(ordinaryLabel.id, 2));
  expect(collapses).toBe(1);

  renderer.emit(press(close.id, 2));
  renderer.emit(press(maximize.id, 2));
  renderer.emit(press(document.id, 2));
  renderer.emit(press(documentIcon.id, 2));
  renderer.emit(press(documentLabel.id, 2));
  expect(collapses).toBe(1);
});
