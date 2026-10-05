// Browser geometry probe; synthetic events are not physical HID evidence.
import { CodeEditorSurface } from "../../sdk/platform/renderer/dom/code-editor.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import { CodeEditor } from "../../sdk/gui/toolkit.ts";

export async function probeEditorPointerGeometry() {
  const fixtures = [
    "abc אבג xyz",
    "abc אב 123 גד xyz",
    "abc مرحبا 123 عالم xyz",
    "a e\u0301 👩🏽‍💻 אבג 🏳️‍🌈 z",
    "one two three four five six seven eight nine ten eleven twelve",
    "abc אבג דהו זחט יכל מנס עפצ קרש ת xyz more words beyond the first row",
  ];
  const results = [];
  for (const source of fixtures) results.push(await probe(source));
  return results;
}
async function probe(source) {
  let previousFocus = document.activeElement;
  while (previousFocus?.shadowRoot?.activeElement)
    previousFocus = previousFocus.shadowRoot.activeElement;
  const state = new CodeEditor().doc(source).lineWrap().state.content.codeEditor;
  const retired = [];
  const session = new TextEditingSession(source, undefined, undefined, (work) =>
    retired.push(work),
  );
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:220px;height:350px;z-index:2147483647;background:white";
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

  try {
    await Promise.resolve();
    const text = host.querySelector(".yore-code-editor").children[1];
    text.setPointerCapture = () => {};
    text.hasPointerCapture = () => false;
    host.querySelector("textarea").focus();
    text.getBoundingClientRect();
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let length = 0;
    while (length < source.length && walker.nextNode()) {
      const node = walker.currentNode;
      nodes.push({ node, from: length, to: length + node.length });
      length += node.length;
    }
    if (length !== source.length)
      throw new Error(
        "Unexpected text projection " +
          JSON.stringify({ source, length, nodes: nodes.map(({ node }) => node.data) }),
      );
    const rects = (offset) => {
      const entry = nodes.find(({ from, to }) => from <= offset && offset <= to);
      const range = document.createRange();
      range.setStart(entry.node, offset - entry.from);
      range.collapse(true);
      return [...range.getClientRects()].filter((rect) => rect.height);
    };
    const boundaries = [
      ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(source),
    ].map((s) => s.index);
    boundaries.push(source.length);
    const candidates = boundaries.flatMap((offset) =>
      rects(offset).map((rect) => ({ offset, rect })),
    );
    const rows = [...new Set(candidates.map(({ rect }) => (rect.top + rect.bottom) / 2))];
    const box = text.getBoundingClientRect();
    let checked = 0;
    const failures = [];
    for (const y of rows) {
      for (let x = box.left + 14; x <= box.right - 14; x += 7) {
        for (const type of ["pointerdown", "pointerup"])
          text.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 19,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              detail: 1,
              clientX: x,
              clientY: y,
              bubbles: true,
              cancelable: true,
            }),
          );
        await surface.inputSettled();
        const selection = session.apply({ input: { type: "read" } }).state.selection;
        const actualRects = rects(selection.focus);
        const actual = actualRects[selection.bidi?.association > 0 ? actualRects.length - 1 : 0];
        const score = (rect) =>
          Math.max(rect.top - y, y - rect.bottom, 0) * 10000 + Math.abs(rect.left - x);
        const best = Math.min(...candidates.map(({ rect }) => score(rect)));
        if (!actual || score(actual) > best + 0.1)
          failures.push({
            x: x - box.left,
            y: y - box.top,
            selection,
            distance: actual && score(actual),
            best,
          });
        checked++;
      }
    }
    if (failures.length)
      throw new Error(
        "Pointer geometry mismatch: " + JSON.stringify({ source, checked, failures }),
      );
    return { source, rows: rows.length, checked };
  } finally {
    surface.dispose();
    session.dispose();
    host.remove();
    await Promise.all(retired);
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }
}
