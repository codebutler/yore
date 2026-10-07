// Real worker vs browser Enter/Shift+Enter reference. No physical input claim.
export async function probeRichBreak() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const host = document.createElement("div");
  host.contentEditable = "true";
  host.style.cssText = "all:initial;display:block;position:fixed;left:-10000px;font:16px serif;color:black;letter-spacing:normal";
  document.body.append(host);
  const fixtures = [
    ["<p>abcd</p>", 2], ["<p><b>ab</b><i>cd</i></p>", 1], ["<p><b>ab</b><i>cd</i></p>", 2],
    ["<p>ab</p>", 0], ["<p>ab</p>", 2], ["<p><b>ab</b></p>", 2], ["<h2>ab</h2>", 2],
    ["<ul><li>ab</li></ul>", 1], ["abc", 0], ["abc", 1], ["abc", 3], ["", 0],
    ["<p></p>", 0], ['<p id="p"><b id="b">ab</b></p>', 0], ['<p id="p"><b id="b">ab</b></p>', 1],
  ];
  const failures = [], markupDifferences = [], emptyParagraphBehavior = [];
  let checks = 0;
  try {
    for (const [source, at] of fixtures) for (const kind of ["paragraph", "line"]) {
      const owner = new RichEditingWorker(() => false);
      try {
        let snapshot = await owner.open(source);
        snapshot = await owner.apply({ session: owner.session, baseRevision: snapshot.state.revision,
          command: { type: "select", selection: { anchor: at, focus: at } } });
        const edited = await owner.input({ type: "break", kind });
        host.innerHTML = source;
        host.focus();
        const before = buildOffsetMap(host), point = before.pointAt(at, "end"), selection = document.getSelection();
        selection.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
        const accepted = document.execCommand(kind === "paragraph" ? "insertParagraph" : "insertLineBreak");
        const map = buildOffsetMap(host);
        const actual = { html: host.innerHTML, text: map.text,
          caret: map.offsetOf(selection.focusNode, selection.focusOffset), bold: document.queryCommandState("bold") };
        host.innerHTML = edited.current.html;
        const projected = buildOffsetMap(host).pointAt(edited.state.selection.focus, "start");
        selection.setBaseAndExtent(projected.node, projected.offset, projected.node, projected.offset);
        const expected = { html: edited.current.html, text: edited.state.text,
          caret: edited.state.selection.focus, bold: document.queryCommandState("bold") };
        checks++;
        if (actual.html !== expected.html) markupDifferences.push({ source, at, kind, actual: actual.html, expected: expected.html });
        if (source === "<p></p>" && !accepted) {
          emptyParagraphBehavior.push({ source, at, kind, browserRejected: true, worker: expected });
          const requiredHtml = kind === "paragraph" ? "<p><br></p><p><br></p>" : "<p><br><br></p>";
          if (expected.html !== requiredHtml || expected.caret !== 1 || expected.text !== "\n\n")
            failures.push({ source, kind, incorrectEmptyParagraph: expected });
        }
        else if (actual.text !== expected.text || actual.caret !== expected.caret || actual.bold !== expected.bold)
          failures.push({ source, at, kind, actual, expected });
      } finally { await owner.dispose(); }
    }
    return { checks, failureCount: failures.length, failures, markupDifferences, emptyParagraphBehavior };
  } finally { host.remove(); }
}
