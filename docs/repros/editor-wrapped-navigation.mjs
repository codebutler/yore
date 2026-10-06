// Browser-only comparison with the preserved known-good view engine.
import { CodeEditorSurface } from "../../sdk/platform/renderer/dom/code-editor.ts";
import { TextEditingSession } from "../../sdk/gui/internal/text-editing.ts";
import { CodeEditor } from "../../sdk/gui/toolkit.ts";
import { EditorView, EditorState, EditorSelection } from "../../vendor/codemirror/codemirror.mjs";

export async function probeEditorWrappedNavigation() {
  const results = [];
  for (const source of [
    "a e\u0301 👩🏽‍💻 אבג 🏳️‍🌈 z more words beyond the first row and back",
    "one two three four five six seven eight nine ten eleven twelve",
    "abc אבג דהו זחט יכל מנס עפצ קרש ת xyz more words beyond the first row",
    "abc مرحبا عالم مرحبا عالم مرحبا عالم xyz more words beyond the first row",
  ])
    results.push(await probe(source));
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

  const referenceHost = document.createElement("div");
  referenceHost.style.cssText =
    "position:fixed;left:300px;top:20px;width:220px;height:350px;z-index:2147483647;background:white";
  document.body.append(referenceHost);
  const viewport = host.querySelector(".yore-code-editor");
  const computed = getComputedStyle(viewport);
  const reference = new EditorView({
    parent: referenceHost,
    state: EditorState.create({
      doc: source,
      extensions: [
        EditorView.lineWrapping,
        EditorView.theme({
          "&": { height: "100%" },
          ".cm-scroller": {
            fontFamily: computed.fontFamily,
            fontSize: computed.fontSize,
            lineHeight: computed.lineHeight,
          },
          ".cm-content": { padding: "12px 14px" },
          ".cm-line": { padding: "0" },
        }),
      ],
    }),
  });
  try {
    viewport.getBoundingClientRect();
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    const input = host.querySelector("textarea");
    const mismatches = [];
    let checked = 0;
    const offsets = [
      ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(source),
    ].map((s) => s.index);
    offsets.push(source.length);
    for (const offset of offsets) {
      for (const extend of [false, true]) {
        for (const right of [false, true]) {
          session.apply({ input: { type: "select", anchor: offset, focus: offset } });
          surface.refresh();
          input.focus();
          let expected = EditorSelection.cursor(offset);
          for (let step = 0; step < 4; step++) {
            expected = reference.moveByChar(expected, right);
            input.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: right ? "ArrowRight" : "ArrowLeft",
                shiftKey: extend,
                bubbles: true,
                cancelable: true,
              }),
            );
            await surface.inputSettled();
            const actual = session.apply({ input: { type: "read" } }).state.selection;
            if (
              actual.focus !== expected.head ||
              actual.anchor !== (extend ? offset : expected.head)
            )
              mismatches.push({ offset, right, extend, step, expected: expected.head, actual });
            checked++;
          }
        }
      }
    }
    if (mismatches.length)
      throw new Error(
        "Wrapped navigation mismatch: " + JSON.stringify({ source, checked, mismatches }),
      );
    return { source, checked };
  } finally {
    reference.destroy();
    referenceHost.remove();
    surface.dispose();
    session.dispose();
    host.remove();
    await Promise.all(retired);
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }
}
