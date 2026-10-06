// Structural worker selection and Enter inside cells, compared with Chromium.
export async function probeRichCell() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const host = document.createElement("div");
  host.contentEditable = "true";
  host.style.cssText = "all:initial;display:block;position:fixed;left:-10000px;font:16px serif;color:black;letter-spacing:normal";
  document.body.append(host);
  const failures = [];
  let checks = 0;
  const boundary = (node, offset) => {
    const path = [];
    for (let current = node; current !== host; current = current.parentNode) path.unshift([...current.parentNode.childNodes].indexOf(current));
    return { path, offset };
  };
  try {
    for (const tag of ["td", "th"]) for (const contents of ["ab", "<b>ab</b>", "<p>ab</p>", "<br>", ""]) for (const at of contents.includes("ab") ? [0, 1, 2] : [0]) {
      const source = `<table><tbody><tr><td>before</td><${tag} id="target" colspan="2">${contents}</${tag}><td>neighbor</td></tr></tbody></table>`;
      const owner = new RichEditingWorker(() => false);
      try {
        const opened = await owner.open(source);
        host.innerHTML = source;
        host.focus();
        const point = buildOffsetMap(host.querySelector("#target")).pointAt(at, "end");
        const selected = boundary(point.node, point.offset);
        await owner.apply({ session: owner.session, baseRevision: opened.state.revision,
          command: { type: "select-tree", selection: { anchor: selected, focus: selected } } });
        const result = await owner.input({ type: "break", kind: "paragraph" });
        const selection = document.getSelection();
        selection.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
        document.execCommand("insertParagraph");
        const actual = buildOffsetMap(host);
        const caret = actual.offsetOf(selection.focusNode, selection.focusOffset);
        checks++;
        if (host.innerHTML !== result.current.html || actual.text !== result.state.text || caret !== result.state.selection.focus)
          failures.push({ tag, contents, at, browser: { html: host.innerHTML, text: actual.text, caret }, worker: { html: result.current.html, text: result.state.text, caret: result.state.selection.focus } });
      } finally { await owner.dispose(); }
    }
    const owner = new RichEditingWorker(() => false);
    try {
      const source = '<table><tbody><tr><td></td><td>neighbor</td></tr></tbody></table>';
      const opened = await owner.open(source);
      const point = { path: [0, 0, 0, 0], offset: 0 };
      const selected = await owner.apply({ session: owner.session, baseRevision: opened.state.revision,
        command: { type: "select-tree", selection: { anchor: point, focus: point } } });
      const typed = await owner.input({ type: "insert-text", text: "X" });
      const edge = await owner.input({ type: "delete", direction: 1 });
      const undone = await owner.input({ type: "undo" });
      const empty = await owner.input({ type: "preedit", text: "", start: 0, length: 0 });
      const candidate = await owner.input({ type: "preedit", text: "日本", start: 0, length: 2 });
      const canceled = await owner.input({ type: "cancel-composition" });
      const cases = {
        exactSelection: JSON.stringify(selected.selection) === JSON.stringify({ anchor: point, focus: point }),
        typedInCell: typed.current.html === '<table><tbody><tr><td>X</td><td>neighbor</td></tr></tbody></table>' && typed.state.selection.focus === 1,
        edgePreserved: edge.current.html === typed.current.html,
        undoTarget: JSON.stringify(undone.selection) === JSON.stringify(selected.selection),
        emptyCandidate: empty.selection.focus.path.join(",") === "0,0,0,0,0",
        candidateInCell: candidate.presentation.html === '<table><tbody><tr><td>日本</td><td>neighbor</td></tr></tbody></table>',
        canceledTarget: canceled.current.source === source && JSON.stringify(canceled.selection) === JSON.stringify(selected.selection),
      };
      for (const [name, pass] of Object.entries(cases)) { checks++; if (!pass) failures.push({ name }); }
    } finally { await owner.dispose(); }
    return { checks, failureCount: failures.length, failures };
  } finally { host.remove(); }
}
