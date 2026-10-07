// Structural clone compatibility. Contextual clipboard styling and OS clipboard
// publication are separate from this Range.cloneContents comparison.
export async function probeRichClipboardClone() {
  const { parseRichHtml, admitRichHtmlTree } = await import("../../sdk/platform/renderer/rich-text-html.ts");
  const { cloneRichSelection } = await import("../../sdk/gui/internal/rich-text/clipboard.ts");
  const { richSelectionPoints } = await import("../../sdk/gui/internal/rich-text/selection.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const policy = wordProcessorPolicy(() => true);
  let checks = 0; const failures = [];
  for (const source of ["<p><b>ab</b><i>cd</i></p>", '<p><a href="page:x">ab</a>cd</p>', "<p>ab</p><p>cd</p>", "<p>a<!--note--><br>b</p>", "<table><tr><td>ab</td><td>cd</td></tr></table>", "<p>א👩🏽‍💻z</p>"]) {
    const { root } = parseRichHtml(source, policy), length = buildOffsetMap(root).length;
    const body = new DOMParser().parseFromString(source, "text/html").body;
    const nodeAt = point => point.path.reduce((node, index) => node.childNodes[index], body);
    for (let from = 0; from <= length; from++) for (let to = from; to <= length; to++) {
      const selection = richSelectionPoints(root, { anchor: from, focus: to });
      const range = document.createRange();
      range.setStart(nodeAt(selection.anchor), selection.anchor.offset);
      range.setEnd(nodeAt(selection.focus), selection.focus.offset);
      const host = document.createElement("div"); host.append(range.cloneContents());
      const actual = admitRichHtmlTree(cloneRichSelection(root, selection), policy).html;
      checks++;
      if (actual !== host.innerHTML) failures.push({ source, from, to, expected: host.innerHTML, actual });
    }
  }
  return { checks, failures };
}

export async function probeRichClipboardContext() {
  const { parseRichHtml, admitRichHtmlTree } = await import("../../sdk/platform/renderer/rich-text-html.ts");
  const { cloneRichInlineContext } = await import("../../sdk/gui/internal/rich-text/clipboard.ts");
  const { richSelectionPoints } = await import("../../sdk/gui/internal/rich-text/selection.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const policy = wordProcessorPolicy(() => true), host = document.createElement("div");
  document.body.append(host);
  try {
    const { root } = parseRichHtml('<table><tr><td><a href="page:x"><b><i>abcd</i></b></a></td></tr></table>', policy);
    const fragment = cloneRichInlineContext(root, richSelectionPoints(root, { anchor: 1, focus: 3 }));
    host.innerHTML = admitRichHtmlTree(fragment, policy).html;
    const painted = getComputedStyle(host.querySelector("i"));
    return { selectedText: host.textContent === "bc", link: host.querySelector("a").getAttribute("href") === "page:x",
      emphasis: painted.fontWeight === "700" && painted.fontStyle === "italic", noTable: !host.querySelector("table,td") };
  } finally { host.remove(); }
}

export async function probeRichFragmentQuery() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const owner = new RichEditingWorker(() => true);
  try {
    let value = await owner.open('<p><a href="page:x"><b>abcd</b></a></p>');
    value = await owner.apply({ session: owner.session, baseRevision: value.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 1 } } });
    const revision = value.state.revision;
    const query = owner.apply({ session: owner.session, baseRevision: revision,
      command: { type: "read-selection-fragment" } }, true);
    const typing = owner.input({ type: "insert-text", text: "X" });
    const captured = await query, changed = await typing;
    const failure = await owner.apply({ session: owner.session, baseRevision: revision,
      command: { type: "read-selection-fragment" } }).catch(error => error);
    return { captured: captured.selectionFragment.offsetText === "bc",
      readOnly: captured.current.source === value.current.source && captured.undo.length === 0,
      revision: captured.selectionFragment.revision === revision && captured.state.revision === revision,
      context: captured.selectionFragment.root.childNodes[0].attributes.href === "page:x",
      laterInput: changed.state.text === "aXd\n" && changed.selectionFragment === undefined,
      stale: failure.message.includes("stale base revision") };
  } finally { await owner.dispose(); }
}

export async function probeRichCapturePresentation() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.contentEditable = "true";
  host.style.position = "fixed"; host.style.left = "-10000px"; document.body.append(host);
  let commits = 0, installedSignal;
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); installedSignal = signal; commits++; };
  });
  try {
    const opened = await controller.open("<b>abcd</b>");
    const selected = await controller.apply({ session: controller.session, baseRevision: opened.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } } });
    const node = host.firstChild.firstChild, signal = installedSignal;
    const fragment = await controller.selectionFragment(selected.state.revision);
    const stableNodes = host.firstChild.firstChild === node;
    const stableSelection = getSelection().anchorNode === node && getSelection().anchorOffset === 1 && getSelection().focusOffset === 3;
    const stableLifetime = !signal.aborted && commits === 2;
    await controller.input({ type: "insert-text", text: "X" });
    return { stableNodes, stableSelection, stableLifetime, captured: fragment.offsetText === "bc",
      nextEdit: host.textContent === "aXd" && commits === 3 && signal.aborted };
  } finally { await controller.dispose(); host.remove(); }
}

// Injected writer only: does not access navigator.clipboard or the OS clipboard.
export async function probeRichCopyLifetime() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const controller = new RichEditingController(() => false, async () => () => {});
  let release, started, signal, copied;
  const held = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  try {
    const initial = await controller.open("abcd");
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } } });
    const copy = controller.copySelection(selected.state.revision, async (fragment, lifetime) => {
      copied = fragment.offsetText; signal = lifetime; started(); await held;
    }).catch(error => error);
    await writing;
    const typed = await controller.input({ type: "insert-text", text: "X" });
    let retired = false;
    const disposal = controller.dispose().then(() => { retired = true; });
    await Promise.resolve();
    const waited = !retired, aborted = signal.aborted;
    release();
    const result = await copy;
    await disposal;
    return { captured: copied === "bc", inputContinued: typed.state.text === "aXd", waited, aborted,
      exactCancellation: result === signal.reason, retired };
  } finally { release?.(); await controller.dispose(); }
}

export async function probeRichCut() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => projection.install(host);
  });
  try {
    const initial = await controller.open("<P><B>abcd</B></P>");
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } } });
    const failure = { kind: "injected clipboard failure" };
    const rejected = await controller.cutSelection(selected.state.revision, async () => { throw failure; }, () => true).catch(error => error);
    const preserved = host.textContent === "abcd";
    let copied, beforeWrite;
    await controller.cutSelection(selected.state.revision, async fragment => {
      beforeWrite = host.textContent; copied = fragment.offsetText;
    }, () => true);
    const cut = host.textContent === "ad" && controller.committed.undo.join() === "Cut";
    const restored = await controller.input({ type: "undo" });
    return { exactFailure: rejected === failure, preserved, beforeWrite: beforeWrite === "abcd",
      copied: copied === "bc", cut, undo: restored.current.source === initial.current.source && host.textContent === "abcd" };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichPasteCheckpoint() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => projection.install(host);
  });
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const reading = new Promise(resolve => { started = resolve; });
  try {
    const initial = await controller.open("<P>abcd</P>");
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 1, focus: 3 } } });
    const paste = controller.pasteSelection(selected.state.revision, async () => {
      started(); await hold; return { type: "html", html: '<b>X</b><script>bad()</script>' };
    }, () => true);
    await reading;
    let settled = false;
    const checkpoint = controller.flush(); void checkpoint.then(() => { settled = true; });
    await Promise.resolve();
    const waited = !settled && host.textContent === "abcd";
    release(); await paste;
    const saved = await checkpoint;
    const painted = host.innerHTML === "<p>a<b>X</b>d</p>";
    await controller.input({ type: "insert-text", text: "Y" });
    const isolated = (await checkpoint).current.html === "<p>a<b>X</b>d</p>";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { waited, painted, isolated, oneUndo: saved.undo.join() === "Paste",
      exactSource: restored.current.source === initial.current.source };
  } finally { release(); await controller.dispose(); host.remove(); }
}

export async function probeRichEmptyPaste() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    const initial = await controller.open("<P>abc</P>");
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 3 } } });
    const node = host.firstChild.firstChild;
    await controller.pasteSelection(selected.state.revision, async () => ({ type: "html", html: "<script>bad()</script>" }), () => true);
    const preserved = host.innerHTML === "<p>abc</p>" && controller.committed.current.source === initial.current.source;
    const selection = getSelection().anchorNode === node && getSelection().anchorOffset === 0 && getSelection().focusOffset === 3;
    const noHistory = controller.committed.undo.length === 0;
    await controller.pasteSelection(controller.committed.state.revision, async () => ({ type: "html", html: "<script>bad()</script><b>safe</b>" }), () => true);
    return { preserved, selection, noHistory, safePaste: host.innerHTML === "<p><b>safe</b></p>", oneUndo: controller.committed.undo.join() === "Paste" };
  } finally { await controller.dispose(); host.remove(); }
}
