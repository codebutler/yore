// Real worker structural selection -> empty-list Enter vs browser command engine.
export async function probeRichListExit() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const host = document.createElement("div");
  host.contentEditable = "true";
  host.style.cssText = "all:initial;display:block;position:fixed;left:-10000px;font:16px serif;color:black;letter-spacing:normal";
  document.body.append(host);
  const sources = [
    '<ul><li>a<ul><li><b><br></b></li></ul></li><li>b</li></ul>',

    '<ul><li><br></li></ul>',
    '<ul><li>a</li><li><br></li><li>b</li></ul>',
    '<ol start="4"><li>a</li><li><br></li><li>b</li></ol>',
    '<blockquote><ul><li><br></li></ul></blockquote>',
    '<ul><li>a<ul><li><br></li></ul></li><li>b</li></ul>',
    '<ul><li>a<ul><li>x</li><li><br></li><li>y</li></ul></li><li>b</li></ul>',
    '<ul id="list"><li id="empty"><b><br></b></li></ul>',
    '<ul id="list"><li>a</li><li><br></li><li>b</li></ul>',
    '<ul><li><ul><li><br></li></ul></li></ul>',
    '<ul><li>a<ul><li><br></li></ul>tail</li><li>b</li></ul>',
  ];
  const failures = [], markupDifferences = [];
  try {
    for (const source of sources) {
      const owner = new RichEditingWorker(() => false);
      try {
        const opened = await owner.open(source);
        host.innerHTML = source;
        host.focus();
        const item = [...host.querySelectorAll("li")].find((node) => !node.querySelector("li") && node.textContent === "");
        const path = [];
        for (let node = item; node !== host; node = node.parentNode) path.unshift([...node.parentNode.childNodes].indexOf(node));
        const point = { path, offset: 0 };
        await owner.apply({ session: owner.session, baseRevision: opened.state.revision,
          command: { type: "select-tree", selection: { anchor: point, focus: point } } });
        const edited = await owner.input({ type: "break", kind: "paragraph" });
        const selection = document.getSelection();
        selection.setBaseAndExtent(item, 0, item, 0);
        document.execCommand("insertParagraph");
        const map = buildOffsetMap(host);
        const actual = { html: host.innerHTML, text: map.text, caret: map.offsetOf(selection.focusNode, selection.focusOffset), bold: document.queryCommandState("bold") };
        host.innerHTML = edited.current.html;
        const after = buildOffsetMap(host).pointAt(edited.state.selection.focus, "start");
        selection.setBaseAndExtent(after.node, after.offset, after.node, after.offset);
        const expected = { html: edited.current.html, text: edited.state.text, caret: edited.state.selection.focus, bold: document.queryCommandState("bold") };
        if (actual.html !== expected.html) markupDifferences.push({ source, actual: actual.html, expected: expected.html });
        if (actual.text !== expected.text || actual.caret !== expected.caret || actual.bold !== expected.bold) failures.push({ source, actual, expected });
      } finally { await owner.dispose(); }
    }
    return { checks: sources.length, failureCount: failures.length, failures, markupDifferences };
  } finally { host.remove(); }
}
