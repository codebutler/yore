import { expect, test } from "bun:test";
import { installHeldText } from "./held-text.ts";

/** A browser field in a page, with an input method's events. */
function page() {
  const field = Object.assign(new EventTarget(), {
    value: "ab",
    selectionStart: 1,
    selectionEnd: 1,
    maxLength: -1,
    setSelectionRange(start: number, end: number) {
      field.selectionStart = start;
      field.selectionEnd = end;
    },
  });
  let held = false;
  let menuOpen = false;
  const heard: string[] = [];
  // The page's window hears an event before the field does: `source` stands for it.
  const source = new EventTarget();
  const send = (
    type: string,
    init: { inputType?: string; cancelable?: boolean; data?: string } = {},
    target: EventTarget = field,
  ) => {
    const event = Object.assign(new Event(type, { cancelable: init.cancelable ?? false }), {
      inputType: init.inputType ?? "",
      data: init.data ?? null,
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
  const stop = installHeldText(
    source,
    () => held,
    () => menuOpen,
  );
  return {
    field,
    heard,
    send,
    stop,
    hold(on: boolean) {
      held = on;
      menuOpen = on;
    },
    /** The menu has closed, and its late keys are still kept. */
    keepLate() {
      held = true;
      menuOpen = false;
    },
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
    end(data?: string) {
      composing = false;
      send("compositionend", data === undefined ? {} : { data });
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

test("text composed once the menu is gone is the field's, though late keys are still kept", () => {
  const p = page();
  p.keepLate();
  p.type("x");
  expect(p.field.value).toBe("ab");
  p.begin();
  p.compose("か");
  p.hold(false);
  p.compose("かな");
  p.end("かな");
  expect(p.field.value).toBe("aかなb");
  expect(p.heard).toContain("compositionend");
  p.stop();
});

test("a value the program sets while text is composed for nobody stays", () => {
  // At the end, and in the middle: the composition goes on in the new value.
  for (const goesOn of [false, true]) {
    const p = page();
    p.hold(true);
    p.begin();
    p.compose("か");
    p.field.value = "new";
    p.field.setSelectionRange(3, 3);
    if (goesOn) {
      p.send("beforeinput", { inputType: "insertCompositionText" });
      p.field.value = "newかな";
      p.field.setSelectionRange(5, 5);
      p.send("input", { inputType: "insertCompositionText" });
    }
    p.end("かな");
    expect(p.heard).toEqual([]);
    expect([p.field.value, p.field.selectionStart, p.field.selectionEnd]).toEqual(["new", 3, 3]);
    // Firefox's last event is told where the field shows what it did not lose.
    p.send("input", { inputType: "insertCompositionText" });
    expect(p.heard).toEqual(goesOn ? [] : ["input"]);
    p.stop();
  }
});

test("the last of a composition goes too when the browser says so only afterwards", () => {
  const p = page();
  p.hold(true);
  p.begin();
  p.compose("かな");
  // Written before compositionend, and its input event comes after it.
  p.field.value = "a仮名b";
  p.end("仮名");
  expect(p.field.value).toBe("ab");
  p.stop();
});

test("the input event that Firefox sends once a composition has ended goes with it", () => {
  // Newer ones tell of the last text before the end, too.
  for (const toldBefore of [false, true]) {
    const p = page();
    p.hold(true);
    p.begin();
    p.compose("かな");
    p.send("beforeinput", { inputType: "insertCompositionText" });
    p.send("compositionupdate");
    p.field.value = "a仮名b";
    if (toldBefore) p.send("input", { inputType: "insertCompositionText" });
    p.end("仮名");
    p.hold(false);
    p.send("input", { inputType: "insertCompositionText" });
    expect(p.heard).toEqual([]);
    expect(p.field.value).toBe("ab");
    // Only that one: the next composition is the field's to its last event.
    p.begin();
    p.compose("か");
    p.end("か");
    p.send("input", { inputType: "insertCompositionText" });
    expect(p.heard.slice(-2)).toEqual(["compositionend", "input"]);
    p.stop();
  }
});

test("where no such event comes, what is written next is heard", () => {
  const dropOne = () => {
    const p = page();
    p.hold(true);
    p.begin();
    p.compose("か");
    p.end("か");
    p.hold(false);
    return p;
  };
  const typing = dropOne();
  typing.type("x");
  expect(typing.heard).toEqual(["beforeinput", "input"]);
  typing.stop();
  const elsewhere = dropOne();
  elsewhere.send("input", { inputType: "insertCompositionText" }, new EventTarget());
  expect(elsewhere.heard).toEqual(["input"]);
  elsewhere.stop();
});

test("a composition cut to the field's length as it ends goes too", () => {
  for (const [maxLength, data, left] of [
    [3, "仮名", "a仮b"],
    // Half a character is not left.
    [4, "野𠮷", "a野b"],
  ] as const) {
    const p = page();
    p.field.maxLength = maxLength;
    p.hold(true);
    p.begin();
    p.compose("かなかな");
    p.field.value = left;
    p.end(data);
    expect(p.field.value).toBe("ab");
    p.stop();
  }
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
