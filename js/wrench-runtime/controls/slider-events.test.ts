import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../../sdk/gui/widget-kernel.ts";
import { hslider } from "./hslider.ts";
import { vslider } from "./vslider.ts";

function committedEvents(kind: typeof hslider | typeof vslider): string[] {
  const instance = kind.build("run", kind.defaultProps(`${kind.namePrefix}1`));
  const events: string[] = [];
  instance.on("Scroll", () => events.push("Scroll"));
  instance.on("Change", () => events.push("Change"));
  const renderer = new RecordingRenderer();
  const mounted = instance.widget.mount(renderer, null);
  try {
    const inputs = renderer.mounts.at(-1)!.inputs;
    inputs.observeFocus({ id: instance.widget.id, focused: true });
    for (const keyKind of ["down", "up"] as const)
      inputs.key({
        kind: keyKind,
        key: "ArrowUp",
        code: "ArrowUp",
        keyCode: 0,
        location: 0,
        repeat: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        composing: false,
        preventDefault() {},
        consume() {},
      });
    return events;
  } finally {
    mounted.dispose();
  }
}

test("HSlider and VSlider emit Scroll while adjusting and Change when the key commits", () => {
  // A key is both a provisional step and a commit, so the default Change
  // handler runs. Drag would be several Scrolls and one Change on release.
  expect(committedEvents(hslider)).toEqual(["Scroll", "Change"]);
  expect(committedEvents(vslider)).toEqual(["Scroll", "Change"]);
});
