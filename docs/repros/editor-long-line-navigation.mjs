// Browser diagnostic: real DOM geometry with synthetic keyboard input.
import { CodeEditorSurface } from "../../sdk/platform/renderer/dom/code-editor.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import { CodeEditor } from "../../sdk/gui/toolkit.ts";

export async function probeEditorLongLineNavigation(length = 10000) {
  return probe("a".repeat(length), [0], [length], 256);
}

export async function probeEditorMultiCaretNavigation() {
  const line = "a".repeat(100) + " אבג مرحبا 123 " + "z".repeat(100);
  const lines = Array.from({ length: 40 }, () => line);
  const starts = lines.map((_, i) => i * (line.length + 1));
  return probe(
    lines.join("\n"),
    starts,
    starts.map((start) => start + line.length),
  );
}

async function probe(source, starts, expected, readLimit = Infinity) {
  let previousFocus = document.activeElement;
  while (previousFocus?.shadowRoot?.activeElement)
    previousFocus = previousFocus.shadowRoot.activeElement;
  const state = new CodeEditor().doc(source).state.content.codeEditor;
  const retired = [];
  const session = new TextEditingSession(source, undefined, undefined, (work) =>
    retired.push(work),
  );
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:600px;height:250px;z-index:2147483647;background:white";
  document.body.append(host);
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
        await session.prepareNavigation(right, extend);
      },
      preparePointer: (_, offset) => session.pointerRuns(offset),
      retire: (work) => retired.push(work),
    },
  );
  const originalRects = Range.prototype.getClientRects;
  let reads = 0;
  try {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    session.apply({
      input: {
        type: "select-ranges",
        ranges: starts.map((at) => ({ anchor: at, focus: at })),
        primary: 0,
      },
    });
    surface.refresh();
    const input = host.querySelector("textarea");
    input.focus();
    Range.prototype.getClientRects = function () {
      reads++;
      return originalRects.call(this);
    };
    const started = performance.now();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "End",
        bubbles: true,
        cancelable: true,
      }),
    );
    await surface.inputSettled();
    const elapsed = performance.now() - started;
    const result = session.apply({ input: { type: "read" } });
    const offsets = result.selections.map((range) => range.focus);
    if (JSON.stringify(offsets) !== JSON.stringify(expected))
      throw new Error("End targets differ: " + JSON.stringify({ offsets, expected }));
    if (reads > readLimit) throw new Error(`Long-line End required ${reads} geometry reads`);
    return { length: source.length, reads, elapsed, offsets };
  } finally {
    Range.prototype.getClientRects = originalRects;
    surface.dispose();
    session.dispose();
    host.remove();
    await Promise.all(retired);
    if (previousFocus?.isConnected) previousFocus.focus();
  }
}
