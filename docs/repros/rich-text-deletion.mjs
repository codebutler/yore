// Compare shared worker keyboard deletion with the existing browser editing engine.
// execCommand is a reference oracle here, not the new editing implementation.
export async function probeRichDeletion() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const host = document.createElement("div");
  host.contentEditable = "true";
  host.style.cssText = "all:initial;display:block;position:fixed;left:-10000px;font:16px serif;color:black;letter-spacing:normal";
  document.body.append(host);
  const failures = [], markupDifferences = [];
  const fixtures = [
    ["<p><b>ab</b></p><p><i>cd</i></p>", 1, 4, -1],
    ["<p>ab</p><p>cd</p>", 2, 4, -1],
    ["<p>ab</p><p>cd</p><p>ef</p>", 7, 1, -1],
    ["<p>ab</p><p>cd</p>", 0, 6, -1],
    ["<p>a</p><p>b</p>", 0, 3, -1],
    ["<p>ab</p><p>cd</p>", 0, 3, -1],
    ["<blockquote><p>ab</p><p>cd</p></blockquote>", 1, 4, -1],
    ["<ul><li>ab</li><li>cd</li></ul>", 1, 4, -1],
    ["<p>ab</p><p>cd</p>", 3, 3, -1],
    ["<p>ab</p><p>cd</p>", 2, 2, 1],
    ["<p><b>ab</b></p><p><i>cd</i></p>", 3, 3, -1],
    ["<p>a</p>", 1, 1, -1],
    ["<p><b>a</b></p>", 1, 1, -1],
    ["<p>a👩🏽‍💻b</p>", 8, 8, -1],
    ["<p>a👩🏽‍💻b</p>", 1, 1, 1],
    ["<p>ae\u0301b</p>", 3, 3, -1],
    ["<p><b>ab</b><i>cd</i></p>", 3, 1, -1],
  ];
  try {
    for (const [source, anchor, focus, direction] of fixtures) {
      const owner = new RichEditingWorker(() => false);
      try {
        let snapshot = await owner.open(source);
        snapshot = await owner.apply({ session: owner.session, baseRevision: snapshot.state.revision,
          command: { type: "select", selection: { anchor, focus } } });
        const edited = await owner.input({ type: "delete", direction });
        host.innerHTML = source;
        host.focus();
        const map = buildOffsetMap(host), selection = document.getSelection();
        const bias = (position) => anchor === focus ? "end" : position === Math.min(anchor, focus) ? "start" : "end";
        const a = map.pointAt(anchor, bias(anchor)), f = map.pointAt(focus, bias(focus));
        selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
        document.execCommand(direction < 0 ? "delete" : "forwardDelete");
        const result = buildOffsetMap(host);
        const caret = result.offsetOf(selection.focusNode, selection.focusOffset);
        const browserHtml = host.innerHTML;
        const browserBold = document.queryCommandState("bold");
        if (browserHtml !== edited.current.html) markupDifferences.push({ source, browser: browserHtml, worker: edited.current.html });
        host.innerHTML = edited.current.html;
        const projected = buildOffsetMap(host).pointAt(edited.state.selection.focus, "end");
        selection.setBaseAndExtent(projected.node, projected.offset, projected.node, projected.offset);
        const workerBold = document.queryCommandState("bold");
        if (result.text !== edited.state.text || caret !== edited.state.selection.focus || browserBold !== workerBold)
          failures.push({ source, anchor, focus, direction, browser: { html: browserHtml, text: result.text, caret, bold: browserBold }, worker: { html: edited.current.html, text: edited.state.text, caret: edited.state.selection.focus, bold: workerBold } });
      } finally { await owner.dispose(); }
    }
    return { checks: fixtures.length, failureCount: failures.length, failures, markupDifferences };
  } finally { host.remove(); }
}
