import { expect, test } from "bun:test";
import { installHeldText } from "./held-text.ts";

/** A browser field in a page, with an input method's events. */
function page() {
  const field = Object.assign(new EventTarget(), {
    value: "ab",
    selectionStart: 1,
    selectionEnd: 1,
    setSelectionRange(start: number, end: number) {
      field.selectionStart = start;
      field.selectionEnd = end;
    },
  });
  let held = false;
  const heard: string[] = [];
  // The page's window hears an event before the field does: `source` stands for it.
  const source = new EventTarget();
  const send = (
    type: string,
    init: { inputType?: string; cancelable?: boolean } = {},
    target: EventTarget = field,
  ) => {
    const event = Object.assign(new Event(type, { cancelable: init.cancelable ?? false }), {
      inputType: init.inputType ?? "",
      ...(type.endsWith("input") ? { isComposing: composing } : {}),
    });
    event.composedPath = () => [target, source];
    const at = { field: true };
    const stopEvent = event.stopImmediatePropagation.bind(event);
    event.stopImmediatePropagation = () => {
      at.field = false;
      stopEvent();
    };
    source.dispatchEvent(event);
    if (at.field) heard.push(type);
    return event;
  };
  let composing = false;
  const stop = installHeldText(source, () => held);
  return {
    field,
    heard,
    send,
    stop,
    hold: (on: boolean) => (held = on),
    type(text: string) {
      if (send("beforeinput", { inputType: "insertText", cancelable: true }).defaultPrevented)
        return;
      field.value += text;
      send("input", { inputType: "insertText" });
    },
    begin() {
      send("compositionstart");
      composing = true;
    },
    compose(text: string) {
      send("beforeinput", { inputType: "insertCompositionText" });
      send("compositionupdate");
      field.value = `a${text}b`;
      field.setSelectionRange(1 + text.length, 1 + text.length);
      send("input", { inputType: "insertCompositionText" });
    },
    /** The composition is over, and nobody says so. */
    lose: () => (composing = false),
    end() {
      composing = false;
      send("compositionend");
    },
  };
}

test("text composed while a menu has the keys leaves the field as it was", () => {
  const p = page();
  p.hold(true);
  p.begin();
  p.compose("か");
  // The menu is gone before the composition ends: it was still the menu's.
  p.hold(false);
  p.compose("かな");
  p.end();
  expect(p.heard).toEqual([]);
  expect([p.field.value, p.field.selectionStart, p.field.selectionEnd]).toEqual(["ab", 1, 1]);
  // The next one is the field's.
  p.begin();
  p.compose("か");
  p.end();
  expect(p.field.value).toBe("aかb");
  expect(p.heard).toEqual([
    "compositionstart",
    "beforeinput",
    "compositionupdate",
    "input",
    "compositionend",
  ]);
  p.stop();
});

test("a field that goes while it is composed into keeps nothing from the others", () => {
  for (const next of ["insertText", "insertCompositionText"]) {
    const p = page();
    p.hold(true);
    p.begin();
    p.compose("か");
    p.hold(false);
    // Its page is gone, and no compositionend came.
    const other = new EventTarget();
    p.send("beforeinput", { inputType: next, cancelable: next === "insertText" }, other);
    p.send("input", { inputType: next }, other);
    expect(p.heard).toEqual(["beforeinput", "input"]);
    p.stop();
  }
});

test("the same field typed into after a composition that never ended hears it", () => {
  const p = page();
  p.hold(true);
  p.begin();
  p.compose("か");
  p.hold(false);
  p.lose();
  p.type("x");
  expect(p.heard).toEqual(["beforeinput", "input"]);
  p.stop();
});

test("a composition that began before the menu goes on", () => {
  const p = page();
  p.begin();
  p.hold(true);
  p.compose("か");
  p.end();
  expect(p.field.value).toBe("aかb");
  expect(p.heard.at(-1)).toBe("compositionend");
  p.stop();
});

test("text with no composition is kept out too, and only while a menu has the keys", () => {
  const p = page();
  p.hold(true);
  p.type("x");
  expect(p.field.value).toBe("ab");
  p.hold(false);
  p.type("y");
  expect(p.field.value).toBe("aby");
  p.hold(true);
  p.stop();
  p.type("z");
  expect(p.field.value).toBe("abyz");
});
