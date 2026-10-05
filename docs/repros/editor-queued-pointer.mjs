// Browser-only regression probe. Run with repository-pinned agent-browser:
// eval '(async()=>await(await import("/docs/repros/editor-queued-pointer.mjs")).probeEditorQueuedPointer())()'
// Pass true to keep the pointer held through preceding queued edits, then drag.
// Events and pointer capture are synthetic; this does not prove physical HID.
import { CodeEditorSurface } from "../../sdk/platform/renderer/dom/code-editor.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import { CodeEditor } from "../../sdk/gui/toolkit.ts";

export async function probeEditorQueuedPointer(drag = false) {
  const source = "abc אבג xyz";
  const state = new CodeEditor().doc(source).state.content.codeEditor;
  const retired = [];
  const session = new TextEditingSession(source, undefined, undefined, (work) =>
    retired.push(work),
  );
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:600px;height:250px;z-index:2147483647;background:white";
  document.body.append(host);
  let release;
  const preparation = new Promise((resolve) => {
    release = resolve;
  });
  const noop = () => {};
  const surface = new CodeEditorSurface(
    host,
    state,
    {
      onChange: noop,
      onSelectionChange: noop,
      onFocus: noop,
      onToggleBreakpoint: noop,
      onBreakpointsMoved: noop,
      onHover: noop,
      onDataTipLink: noop,
      onCompletionChange: noop,
      onCodeAction: noop,
      onSubmit: noop,
      onHistory: noop,
    },
    (request) => session.apply(request, false, { code: true, codeState: state }),
    {
      prepareNavigation: async (_, right, extend) => {
        await preparation;
        await session.prepareNavigation(right, extend);
      },
      preparePointer: (_, offset) => session.pointerRuns(offset),
      retire: (work) => retired.push(work),
    },
  );
  const read = () => session.apply({ input: { type: "read" } });
  try {
    await Promise.resolve();
    session.apply({ input: { type: "select", anchor: 4, focus: 4 } });
    surface.refresh();
    const input = host.querySelector("textarea");
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      }),
    );
    input.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "\n",
        bubbles: true,
        cancelable: true,
      }),
    );
    const text = host.querySelector(".yore-code-editor").children[1];
    text.setPointerCapture = () => {};
    text.hasPointerCapture = () => false;
    const box = text.getBoundingClientRect();
    const pointer = (type, x) =>
      text.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 9,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          detail: 1,
          clientX: x,
          clientY: box.top + 20,
          bubbles: true,
          cancelable: true,
        }),
      );
    pointer("pointerdown", box.right - 20);
    if (!drag) pointer("pointerup", box.right - 20);
    release();
    await surface.inputSettled();
    const queued = read().state.selection.focus;
    if (drag) pointer("pointermove", box.left + 14);
    else pointer("pointerdown", box.right - 20);
    pointer("pointerup", drag ? box.left + 14 : box.right - 20);
    await surface.inputSettled();
    const final = read();
    const selection = final.state.selection;
    if (
      queued > final.document.indexOf("\n") ||
      final.document !== "abc אב\nג xyz" ||
      (drag ? selection.anchor !== queued || selection.focus !== 0 : selection.focus !== queued)
    ) {
      throw new Error(
        "Queued pointer regression: " +
          JSON.stringify({ queued, selection, document: final.document }),
      );
    }
    return { queued, selection, document: final.document };
  } finally {
    release();
    surface.dispose();
    session.dispose();
    host.remove();
    await Promise.all(retired);
  }
}
