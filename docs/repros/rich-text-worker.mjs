// Real module-worker probe, run through pinned agent-browser in a ready desktop.
// No OS keyboard/IME acceptance is implied by these programmatic commands.
export async function probeRichWorker() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const seen = [];
  const failure = { code: "PROBE_LINK_FAILURE" };
  const owner = new RichEditingWorker((href) => {
    seen.push(href);
    if (href === "fail:item") throw failure;
    return href.startsWith("page:");
  });
  try {
    let current = await owner.open('<p><a href="page:one">ab</a><a href="deny:two">c</a></p>');
    const opened = current.current.html === '<p><a href="page:one">ab</a><a>c</a></p>';
    const apply = async (command) =>
      (current = await owner.apply({
        session: owner.session,
        baseRevision: current.state.revision,
        command,
      }));
    await apply({ type: "select", selection: { anchor: 1, focus: 2 } });
    const source = current.current.source;
    await apply({ type: "preedit", text: "に", start: 1, length: 0 });
    const provisional =
      current.current.source === source &&
      current.undo.length === 0 &&
      current.state.composing.end === 2;
    await apply({ type: "commit-composition", text: "日本" });
    const committed = current.state.text === "a日本c\n" && current.undo.length === 1;
    await apply({ type: "undo" });
    const undone = current.current.source === source;
    let caught;
    try {
      await apply({
        type: "replace",
        label: "Paste",
        range: { from: 0, to: 0 },
        content: { type: "html", html: '<a href="fail:item">x</a>' },
      });
    } catch (error) {
      caught = error;
    }
    await apply({ type: "read" });
    return {
      opened,
      provisional,
      committed,
      undone,
      exactPolicyFailure: caught === failure,
      failureAtomic: current.current.source === source,
      seen,
    };
  } finally {
    await owner.dispose();
  }
}

export async function probeRichInputOrdering() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const owner = new RichEditingWorker(() => false);
  try {
    const initial = await owner.open("<p><b>old</b></p>");
    const selection = owner.apply({
      session: owner.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 0 } },
    });
    const typing = ["א", "👩🏽‍💻", "e\u0301"].map((text) => owner.input({ type: "insert-text", text }));
    const stale = owner.apply({
      session: owner.session, baseRevision: initial.state.revision,
      command: { type: "replace", label: "Paste", range: { from: 0, to: 0 }, content: { type: "text", text: "late" } },
    }).catch((error) => error.message);
    await selection;
    const results = await Promise.all(typing);
    const undo = owner.input({ type: "undo" });
    const redo = owner.input({ type: "redo" });
    const candidates = ["に", "日本"].map((text) => owner.input({ type: "preedit", text, start: text.length, length: 0 }));
    const committed = owner.input({ type: "commit-composition" });
    const following = owner.input({ type: "insert-text", text: "語" });
    return {
      orderedTyping: results[2].current.html === "<p><b>א👩🏽‍💻e\u0301</b></p>",
      orderedCaret: results.map((result) => result.state.selection.focus).join(",") === "1,8,10",
      staleRejected: await stale === "Rich editing command has a stale base revision",
      undo: (await undo).current.html === results[1].current.html,
      redo: (await redo).current.html === results[2].current.html,
      provisional: (await Promise.all(candidates)).every((result) => result.current.html === results[2].current.html),
      committed: (await committed).state.composing === null,
      following: (await following).current.html === "<p><b>א👩🏽‍💻e\u0301日本語</b></p>",
    };
  } finally {
    await owner.dispose();
  }
}

export async function probeRichTypingFont() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const owner = new RichEditingWorker(() => false);
  const host = document.createElement("div");
  document.body.append(host);
  try {
    let value = await owner.open("<P><B>ab</B></P>");
    const apply = async command => value = await owner.apply({
      session: owner.session, baseRevision: value.state.revision, command,
    });
    await apply({ type: "select", selection: { anchor: 1, focus: 1 } });
    await apply({ type: "typing-font", mark: "bold" });
    await apply({ type: "typing-font", mark: "italic" });
    const untouched = value.current.source === "<P><B>ab</B></P>" && value.undo.length === 0;
    value = await owner.input({ type: "insert-text", text: "X" });
    host.innerHTML = value.current.html;
    const typed = getComputedStyle(host.querySelector("span"));
    const typedStyle = typed.fontWeight === "400" && typed.fontStyle === "italic";
    const singleTyping = value.undo.join() === "Typing";
    const confirmedFont = value.fontFormat.bold === false && value.fontFormat.italic === true;
    const source = value.current.source;
    value = await owner.input({ type: "preedit", text: "候", start: 0, length: 1 });
    host.innerHTML = value.presentation.html;
    const spans = [...host.querySelectorAll("span")];
    const candidate = spans.find(el => el.textContent === "候");
    const provisional = value.current.source === source && getComputedStyle(candidate).fontStyle === "italic";
    value = await owner.input({ type: "cancel-composition" });
    const canceled = value.current.source === source && value.typingFont.italic === true;
    value = await owner.input({ type: "undo" });
    const undone = value.current.source === "<P><B>ab</B></P>" && Object.keys(value.typingFont).length === 0;
    return { untouched, typedStyle, confirmedFont, singleTyping, provisional, canceled, undone };
  } finally {
    host.remove();
    await owner.dispose();
  }
}

export async function probeRichRangeFont() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const cases = [
    ['<p style="font-weight:700"><a href="https://example.test/"><i>abcd</i></a></p>', "bold", false, 1, 3],
    ['<b><span style="font-weight:normal">abcd</span></b>', "bold", true, 1, 3],
    ['<span style="font-weight:var(--weight)">abcd</span>', "bold", false, 0, 4],
    ['<i style="font-style:italic!important">abcd</i>', "italic", false, 1, 3],
  ];
  const results = [];
  for (const [source, mark, enabled, from, to] of cases) {
    const owner = new RichEditingWorker(() => true);
    const host = document.createElement("div");
    document.body.append(host);
    try {
      const opened = await owner.open(source);
      const value = await owner.apply({ session: owner.session, baseRevision: opened.state.revision,
        command: { type: "mark", label: mark, mark, enabled, range: { from, to } } });
      host.innerHTML = value.current.html;
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let node, position = 0, matches = true;
      while ((node = walker.nextNode())) {
        const style = getComputedStyle(node.parentElement);
        for (let i = 0; i < node.length; i++, position++)
          if (position >= from && position < to)
            matches &&= (mark === "bold" ? Number(style.fontWeight) >= 600 : style.fontStyle !== "normal") === enabled;
      }
      const undone = await owner.input({ type: "undo" });
      results.push({ source, matches, oneUndo: value.undo.length === 1,
        exactSource: undone.current.source === source });
    } finally { host.remove(); await owner.dispose(); }
  }
  return results;
}

export async function probeRichFontToggle() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const results = [];
  for (const source of ["<b>ab</b>cd", "ab<b>cd</b>"])
    for (const backwards of [false, true]) {
      const owner = new RichEditingWorker(() => false);
      const legacy = document.createElement("div"), shared = document.createElement("div");
      legacy.contentEditable = "true";
      document.body.append(legacy, shared);
      const weights = host => {
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        const result = []; let node;
        while ((node = walker.nextNode()))
          for (const character of node.data) result.push([character, getComputedStyle(node.parentElement).fontWeight]);
        return result;
      };
      try {
        legacy.innerHTML = source; legacy.focus();
        const walker = document.createTreeWalker(legacy, NodeFilter.SHOW_TEXT);
        const first = walker.nextNode(), last = walker.nextNode();
        getSelection().setBaseAndExtent(backwards ? last : first, backwards ? 2 : 0,
          backwards ? first : last, backwards ? 0 : 2);
        document.execCommand("bold");
        const opened = await owner.open(source);
        await owner.apply({ session: owner.session, baseRevision: opened.state.revision,
          command: { type: "select", selection: backwards ? { anchor: 4, focus: 0 } : { anchor: 0, focus: 4 } } });
        const result = await owner.input({ type: "format-font", mark: "bold" });
        shared.innerHTML = result.current.html;
        results.push({ source, backwards, matches: JSON.stringify(weights(shared)) === JSON.stringify(weights(legacy)),
          singleUndo: result.undo.join() === "Bold" });
      } finally { legacy.remove(); shared.remove(); await owner.dispose(); }
    }
  return results;
}

export async function probeRichFontIdempotence() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const owner = new RichEditingWorker(() => false);
  const host = document.createElement("div"); document.body.append(host);
  try {
    const source = '<P><span style="font-weight:700">ab</span>cd</P>';
    let value = await owner.open(source);
    const apply = async (from, to) => value = await owner.apply({ session: owner.session,
      baseRevision: value.state.revision,
      command: { type: "mark", label: "Bold", mark: "bold", enabled: true, range: { from, to } } });
    await apply(0, 2);
    const noOp = value.current.source === source && value.undo.length === 0;
    await apply(0, 4);
    host.innerHTML = value.current.html;
    const unchangedWeight = getComputedStyle(host.querySelector("span")).fontWeight === "700";
    const newlyBold = getComputedStyle(host.querySelector("b")).fontWeight === "700";
    value = await owner.input({ type: "undo" });
    await apply(0, 2);
    return { noOp, unchangedWeight, newlyBold,
      sourceAndRedo: value.current.source === source && value.redo.length === 1 };
  } finally { host.remove(); await owner.dispose(); }
}

// Renderer contract probe; this does not exercise OS input or the rich worker.
export async function probeNumericRangeWeights() {
  const { renderStyledText } = await import("../../sdk/platform/renderer/dom/dom-styled-text.ts");
  const { documentHtml, readDocument } = await import("../../sdk/platform/renderer/dom/rich-text-document.ts");
  const weights = [450, 650, 950];
  const state = { text: "abc", ranges: weights.map((weight, start) => ({ start, end: start + 1, format: { weight } })), links: [] };
  const host = document.createElement("div"); document.body.append(host);
  try {
    renderStyledText(host, state);
    const painted = [...host.querySelectorAll("[data-yore-run]")].map(node => Number(getComputedStyle(node).fontWeight));
    const html = documentHtml([{ kind: "paragraph", text: state }]);
    const body = new DOMParser().parseFromString(html, "text/html").body;
    const blocks = readDocument(body);
    const imported = blocks[0].text.ranges.map(range => range.format.weight);
    const reset = new DOMParser().parseFromString('<p><b><span style="font-weight:normal">x</span></b></p>', "text/html").body;
    return { painted: JSON.stringify(painted) === JSON.stringify(weights),
      roundTrip: JSON.stringify(imported) === JSON.stringify(weights),
      explicitReset: readDocument(reset)[0].text.ranges[0].format.weight === "normal" };
  } finally { host.remove(); }
}

export async function probeRangeSlants() {
  const { renderStyledText } = await import("../../sdk/platform/renderer/dom/dom-styled-text.ts");
  const { documentHtml, readDocument } = await import("../../sdk/platform/renderer/dom/rich-text-document.ts");
  const { lowerStyledText, raiseStyledText } = await import("../../sdk/gui/internal/styled-text-state.ts");
  const slants = ["normal", "italic", "oblique"];
  const state = { text: "abc", ranges: slants.map((fontStyle, start) => ({ start, end: start + 1, format: { weight: 650, fontStyle } })), links: [] };
  const host = document.createElement("div"); host.style.fontStyle = "italic"; document.body.append(host);
  try {
    const lowered = lowerStyledText(raiseStyledText(state)).styled;
    renderStyledText(host, lowered);
    const painted = [...host.querySelectorAll("[data-yore-run]")].map(node => getComputedStyle(node).fontStyle);
    const body = new DOMParser().parseFromString(documentHtml([{ kind: "paragraph", text: lowered }]), "text/html").body;
    const restored = readDocument(body)[0].text;
    const child = raiseStyledText({ text: "x", ranges: [{ start: 0, end: 1, format: { underline: true } }], links: [] });
    renderStyledText(host, lowerStyledText(child.bold().italic()).styled);
    const inherited = getComputedStyle(host.querySelector("[data-yore-run]"));
    const inheritedFormatting = inherited.fontWeight === "700" && inherited.fontStyle === "italic" && inherited.textDecorationLine.includes("underline");
    return { inheritedFormatting, painted: JSON.stringify(painted) === JSON.stringify(slants),
      toolkitRoundTrip: JSON.stringify(lowered) === JSON.stringify(state),
      htmlRoundTrip: restored.ranges.every((range, index) => range.format.fontStyle === slants[index] && range.format.weight === 650) };
  } finally { host.remove(); }
}

export async function probeRichBlockFormat() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    const source = '<P id="first"><b>one</b></P><p>two</p>';
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 7, focus: 0 } } });
    const formatted = await controller.input({ type: "format-block", tag: "H2" });
    const rendered = host.innerHTML === '<h2 id="first"><b>one</b></h2><h2>two</h2>';
    const directional = formatted.state.selection.anchor === 7 && formatted.state.selection.focus === 0;
    const oneUndo = formatted.undo.join() === "Paragraph format";
    const restored = await controller.input({ type: "undo" });
    await controller.input({ type: "format-block", tag: "P" });
    const redone = await controller.input({ type: "redo" });
    return { rendered, directional, oneUndo, exactSource: restored.current.source === source,
      noOpKeepsRedo: redone.current.html === formatted.current.html };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichParagraphNormalization() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const cases = [
    { source: "one<br>two", selection: { anchor: 1, focus: 2 }, html: "<h2>one</h2>two" },
    { source: "root<p>paragraph</p>", selection: { anchor: 10, focus: 0 }, html: "<h2>root</h2><h2>paragraph</h2>" },
    { source: '<ul><li id="item">one</li></ul>', selection: { anchor: 1, focus: 2 }, html: '<ul><li id="item"><h2>one</h2></li></ul>' },
  ];
  cases.push({ source: '<span id="owned"><b>one<br>two</b></span>', selection: { anchor: 1, focus: 2 }, html: '<h2><span id="owned"><b>one</b></span></h2><span><b>two</b></span>' });
  cases.push({ source: '<p id="paragraph"><b>one<br>two</b></p>', selection: { anchor: 1, focus: 2 }, html: '<h2 id="paragraph"><b>one</b></h2><p><b>two</b></p>' });
  const results = [];
  for (const fixture of cases) {
    const host = document.createElement("div"); document.body.append(host);
    const controller = new RichEditingController(() => false, async (value, signal) => {
      const projection = await buildRichTextProjection(document, value.root, { signal });
      return () => { projection.install(host); projection.select(getSelection(), value.selection); };
    });
    try {
      const opened = await controller.open(fixture.source);
      await controller.apply({ session: controller.session, baseRevision: opened.state.revision,
        command: { type: "select", selection: fixture.selection } });
      const formatted = await controller.input({ type: "format-block", tag: "H2" });
      const rendered = host.innerHTML === fixture.html;
      const undo = await controller.input({ type: "undo" });
      results.push({ rendered, oneUndo: formatted.undo.length === 1, exactSource: undo.current.source === fixture.source });
    } finally { await controller.dispose(); host.remove(); }
  }
  return results;
}

export async function probeRichAlignment() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    const source = '<p style="color:red;text-align:right!important">one<br>two</p><p style="all:initial!important">three</p>';
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 0, focus: 13 } } });
    const aligned = await controller.input({ type: "align-block", alignment: "center" });
    const paragraphs = [...host.querySelectorAll("p")];
    const computed = paragraphs.every(node => getComputedStyle(node).textAlign === "center");
    const retained = getComputedStyle(paragraphs[0]).color === "rgb(255, 0, 0)" && paragraphs[0].querySelector("br") !== null;
    const unchanged = await controller.input({ type: "align-block", alignment: "center" });
    const undo = await controller.input({ type: "undo" });
    const point = { path: [], offset: 1 };
    await controller.apply({ session: controller.session, baseRevision: undo.state.revision,
      command: { type: "select-tree", selection: { anchor: point, focus: point } } });
    await controller.input({ type: "align-block", alignment: "center" });
    const boundaryTargetsNext = getComputedStyle(host.children[0]).textAlign === "right" && getComputedStyle(host.children[1]).textAlign === "center";
    const boundaryPreserved = getSelection().anchorNode === host && getSelection().anchorOffset === 1;
    return { computed, retained, oneUndo: aligned.undo.join() === "Paragraph alignment",
      noOp: unchanged.state.revision === aligned.state.revision, exactSource: undo.current.source === source, boundaryTargetsNext, boundaryPreserved, confirmed: aligned.paragraphFormat.tag === "P" && aligned.paragraphFormat.alignment === "center" };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichListJourney() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    await controller.open("");
    await controller.input({ type: "create-list", kind: "UL" });
    await controller.input({ type: "insert-text", text: "one" });
    await controller.input({ type: "break", kind: "paragraph" });
    await controller.input({ type: "insert-text", text: "two" });
    const items = [...host.querySelectorAll("li")];
    const twoItems = items.length === 2 && items[0].textContent === "one" && items[1].textContent === "two";
    const caretInside = items[1].querySelector("p").contains(getSelection().focusNode);
    await controller.input({ type: "break", kind: "paragraph" });
    await controller.input({ type: "break", kind: "paragraph" });
    await controller.input({ type: "insert-text", text: "outside" });
    const exited = host.lastElementChild.tagName === "DIV" && host.lastElementChild.textContent === "outside";
    const retainedList = host.querySelectorAll("li").length === 2;
    const snapshot = await controller.flush();
    const reopened = new DOMParser().parseFromString(snapshot.current.html, "text/html").body.innerHTML;
    return { twoItems, caretInside, exited, retainedList, stableHtml: reopened === snapshot.current.html };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichListConversion() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    const source = '<OL id="list" start="5"><li><b>one</b></li><li>two</li></OL>';
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 7, focus: 0 } } });
    const converted = await controller.input({ type: "create-list", kind: "UL" });
    const list = host.firstElementChild;
    const rendered = list.tagName === "UL" && getComputedStyle(list).listStyleType === "disc";
    const preserved = list.id === "list" && list.querySelectorAll("li").length === 2 && !list.querySelector("p") && !!list.querySelector("b");
    const noNumbering = !list.hasAttribute("start");
    const restored = await controller.input({ type: "undo" });
    return { rendered, preserved, noNumbering, directional: converted.state.selection.anchor === 7 && converted.state.selection.focus === 0,
      oneUndo: converted.undo.length === 1, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichPartialListConversion() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const results = [];
  for (const fixture of [
    { source: '<ol id="numbers" start="5"><li>a</li><li value="10">b</li><li>c</li></ol>', starts: [5, 11], reversed: false },
    { source: '<ol id="numbers" reversed><li>a</li><li>b</li><li>c</li></ol>', starts: [3, 1], reversed: true },
  ]) {
    const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
    const controller = new RichEditingController(() => false, async (value, signal) => {
      const projection = await buildRichTextProjection(document, value.root, { signal });
      return () => { projection.install(host); projection.select(getSelection(), value.selection); };
    });
    try {
      const initial = await controller.open(fixture.source);
      await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
        command: { type: "select", selection: { anchor: 2, focus: 3 } } });
      await controller.input({ type: "create-list", kind: "UL" });
      const lists = [...host.children];
      const split = lists.map(node => node.tagName).join() === "OL,UL,OL";
      const numbering = lists[0].start === fixture.starts[0] && lists[2].start === fixture.starts[1] && lists[0].reversed === fixture.reversed && lists[2].reversed === fixture.reversed;
      const uniqueId = host.querySelectorAll('[id="numbers"]').length === 1;
      const selectionText = getSelection().toString();
      const selectionEndpoints = { userSelect: getComputedStyle(host).userSelect, leafUserSelect: getComputedStyle(getSelection().anchorNode.parentElement).userSelect, leafDisplay: getComputedStyle(getSelection().anchorNode.parentElement).display, anchorText: getSelection().anchorNode?.textContent, focusText: getSelection().focusNode?.textContent, anchor: getSelection().anchorNode?.nodeName, anchorOffset: getSelection().anchorOffset, focus: getSelection().focusNode?.nodeName, focusOffset: getSelection().focusOffset };
      const selected = selectionText === "b";
      const restored = await controller.input({ type: "undo" });
      results.push({ split, numbering, uniqueId, selected, selectionText, selectionEndpoints, exactSource: restored.current.source === fixture.source });
    } finally { await controller.dispose(); host.remove(); }
  }
  return results;
}

export async function probeRichListRemoval() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<ol id="numbers" start="5"><li>a</li><li id="item" value="10"><b>b</b></li><li>c</li></ol>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 2, focus: 3 } } });
    await controller.input({ type: "remove-list" });
    const fragments = [...host.children];
    const split = fragments.map(node => node.tagName).join() === "OL,DIV,OL";
    const numbering = fragments[0].start === 5 && fragments[2].start === 11;
    const item = host.querySelector("#item");
    const retained = item.tagName === "DIV" && item.querySelector("b").textContent === "b" && !item.hasAttribute("value");
    const selected = getSelection().toString() === "b";
    await controller.input({ type: "insert-text", text: "replacement" });
    const typedInItem = host.querySelector("#item").textContent === "replacement";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { split, numbering, retained, selected, typedInItem, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichListToggle() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p id="item">text</p>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 4, focus: 0 } } });
    const bullets = await controller.input({ type: "toggle-list", kind: "UL" });
    const bulleted = bullets.listKind === "UL" && host.firstElementChild.tagName === "UL";
    const numbers = await controller.input({ type: "toggle-list", kind: "OL" });
    const numbered = numbers.listKind === "OL" && host.firstElementChild.tagName === "OL";
    const removed = await controller.input({ type: "toggle-list", kind: "OL" });
    const unlisted = removed.listKind === null && !host.querySelector("ul,ol,li");
    const selected = getSelection().toString() === "text" && getSelection().anchorOffset === 4;
    const undo = await controller.input({ type: "undo" });
    const restoredState = undo.listKind === "OL" && host.firstElementChild.tagName === "OL";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { bulleted, numbered, unlisted, selected, restoredState, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichMultiParagraphItem() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<ul><li id="item"><p id="one">abcd</p><p id="two">tail</p></li></ul>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 2, focus: 2 } } });
    await controller.input({ type: "break", kind: "paragraph" });
    const items = [...host.querySelectorAll("li")];
    const order = items.length === 2 && items[0].textContent === "ab" && items[1].textContent === "cdtail";
    const uniqueIds = ["item", "one", "two"].every(id => host.querySelectorAll(`[id="${id}"]`).length === 1);
    const caret = getSelection().anchorNode.textContent === "cd" && getSelection().anchorOffset === 0;
    await controller.input({ type: "insert-text", text: "X" });
    const typed = host.querySelectorAll("li")[1].firstElementChild.textContent === "Xcd";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { order, uniqueIds, caret, typed, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichListIndent() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<ul><li id="first">a</li><li id="item"><b>b</b></li><li>c</li></ul>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 2 } } });
    await controller.input({ type: "indent-list" });
    const item = host.querySelector("#item");
    const nested = item.parentElement.tagName === "UL" && item.parentElement.parentElement.id === "first";
    const retained = item.querySelector("b").textContent === "b" && host.querySelectorAll('[id="item"]').length === 1;
    const selected = getSelection().toString() === "b" && getSelection().anchorOffset === 1;
    await controller.input({ type: "insert-text", text: "replacement" });
    const typed = host.querySelector("#item").textContent === "replacement";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { nested, retained, selected, typed, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichListOutdent() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<ul><li id="parent">a<ol id="nested" start="5"><li>b</li><li id="item"><b>c</b></li><li>d</li></ol><p>tail</p></li></ul>';
  try {
    const initial = await controller.open(source);
    const at = initial.state.text.indexOf("c");
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: at + 1, focus: at } } });
    await controller.input({ type: "outdent-list" });
    const item = host.querySelector("#item");
    const lifted = item.parentElement === host.firstElementChild;
    const trailing = item.querySelector("ol").start === 7 && item.lastElementChild.textContent === "tail";
    const retained = host.querySelectorAll('[id="nested"]').length === 1 && item.querySelector("b").textContent === "c";
    const selected = getSelection().toString() === "c" && getSelection().anchorOffset === 1;
    await controller.input({ type: "insert-text", text: "replacement" });
    const typed = host.querySelector("#item").firstElementChild.textContent === "replacement";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { lifted, trailing, retained, selected, typed, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichMixedOutdent() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<ol id="outer" start="5"><li>a<ul><li id="nested">b</li></ul></li><li id="top">c</li><li>d</li></ol>';
  try {
    const initial = await controller.open(source);
    const before = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: initial.state.text.indexOf("c") + 1, focus: initial.state.text.indexOf("b") } } });
    const changed = await controller.input({ type: "outdent-list" });
    const lifted = host.querySelector("#nested").parentElement === host.firstElementChild;
    const removed = host.querySelector("#top").tagName === "DIV";
    const numbering = host.lastElementChild.start === 7;
    const selection = getSelection();
    const selected = selection.getRangeAt(0).cloneContents().textContent === "bc" && selection.anchorNode.textContent === "c" && selection.focusNode.textContent === "b";
    const oneRevision = changed.state.revision === before.state.revision + 1;
    const restored = await controller.input({ type: "undo" });
    return { lifted, removed, numbering, selected, oneRevision, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichMixedListCreation() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p id="lead">one</p><ul id="list"><li><b>two</b></li></ul><p>three</p>';
  try {
    const initial = await controller.open(source);
    const before = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: initial.state.text.length, focus: 0 } } });
    const changed = await controller.input({ type: "toggle-list", kind: "UL" });
    const joined = host.children.length === 1 && host.firstElementChild.children.length === 3;
    const retained = host.querySelectorAll('[id="list"]').length === 1 && host.querySelector("#lead").textContent === "one" && host.querySelector("b").textContent === "two";
    const selected = getSelection().getRangeAt(0).cloneContents().textContent === "onetwothree" && changed.selection.anchor.path.join() !== changed.selection.focus.path.join();
    const oneRevision = changed.state.revision === before.state.revision + 1 && changed.undo.length === 1;
    const confirmed = changed.listKind === "UL";
    const restored = await controller.input({ type: "undo" });
    return { joined, retained, selected, oneRevision, confirmed, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichLinks() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p><a id="link" href="https://old.test"><b>abc</b></a>after</p>';
  try {
    const initial = await controller.open(source), point = { path: [0, 0, 0, 0], offset: 3 };
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select-tree", selection: { anchor: point, focus: point } } });
    const affinity = selected.link?.href === "https://old.test";
    const changed = await controller.apply({ session: controller.session, baseRevision: selected.state.revision,
      command: { type: "set-link", range: { from: 3, to: 3 }, href: "https://new.test/" } });
    const anchor = host.querySelector("a");
    const retargeted = anchor.getAttribute("href") === "https://new.test/" && anchor.rel === "noopener noreferrer" && anchor.target === "_blank";
    const retained = anchor.id === "link" && anchor.querySelector("b").textContent === "abc";
    const removed = await controller.apply({ session: controller.session, baseRevision: changed.state.revision,
      command: { type: "set-link", range: { from: 3, to: 3 }, href: null } });
    const unlinked = !host.querySelector("a") && host.querySelector("#link b").textContent === "abc" && removed.link === null;
    const caret = getSelection().anchorNode.textContent === "abc" && getSelection().anchorOffset === 3;
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { affinity, retargeted, retained, unlinked, caret, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichFontChoice() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p style="font-family:serif;font-size:small!important"><a id="link" href="https://example.test/">abc</a></p>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 0 } } });
    await controller.input({ type: "font-choice", choice: { family: "Arial" } });
    const changed = await controller.input({ type: "font-choice", choice: { size: 5 } });
    const leaf = host.querySelector("#link span span");
    const family = getComputedStyle(leaf).fontFamily === "Arial";
    const sizeReference = document.createElement("span"); sizeReference.style.fontSize = "x-large"; host.append(sizeReference);
    const size = getComputedStyle(leaf).fontSize === getComputedStyle(sizeReference).fontSize; sizeReference.remove();
    const selected = getSelection().toString() === "abc";
    const retained = host.querySelector("#link").getAttribute("href") === "https://example.test/";
    const repeated = await controller.input({ type: "font-choice", choice: { size: 5 } });
    const noOp = repeated.state.revision === changed.state.revision;
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { family, size, selected, retained, noOp, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichTextColor() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; host.style.setProperty("--c-accent", "10 20 30"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p><a id="link" href="https://example.test/">abc</a></p>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 0 } } });
    const color = { token: "accent", opacity: 1 };
    const changed = await controller.input({ type: "text-color", color });
    const expression = changed.current.html.includes("data-yore-text-color") && !changed.current.html.includes("var(--c-accent)");
    const first = getComputedStyle(host.querySelector("#link span")).color;
    host.style.setProperty("--c-accent", "40 50 60");
    const liveTheme = first === "rgb(10, 20, 30)" && getComputedStyle(host.querySelector("#link span")).color === "rgb(40, 50, 60)";
    const selected = getSelection().toString() === "abc";
    const repeated = await controller.input({ type: "text-color", color });
    const noOp = repeated.state.revision === changed.state.revision;
    const adaptive = await controller.input({ type: "text-color", color: { light: { rgb: [1, 2, 3], opacity: 1 }, dark: { rgb: [200, 210, 220], opacity: 1 } } });
    host.style.colorScheme = "light";
    const light = getComputedStyle(host.querySelector("#link span span")).color;
    host.style.colorScheme = "dark";
    const dark = getComputedStyle(host.querySelector("#link span span")).color;
    const appearance = adaptive.current.html.includes("data-yore-text-color") && light === "rgb(1, 2, 3)" && dark === "rgb(200, 210, 220)";
    await controller.input({ type: "undo" });
    const restored = await controller.input({ type: "undo" });
    return { expression, liveTheme, selected, noOp, appearance, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichTextColorImportExport() {
  const { RichTextSurface } = await import("../../sdk/platform/renderer/dom/rich-text.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const host = document.createElement("div");
  host.style.setProperty("--c-accent", "10 20 30");
  document.body.append(host);
  const surface = new RichTextSurface(host, { className: "yore-selectable", contentCss: "", policy: wordProcessorPolicy(() => false) });
  try {
    surface.setHtml('<p><span data-yore-text-color="{&quot;token&quot;:&quot;accent&quot;,&quot;opacity&quot;:1}">color</span></p>');
    const span = host.querySelector("span");
    const imported = getComputedStyle(span).color === "rgb(10, 20, 30)";
    const before = surface.getHtml();
    const exported = surface.getStandaloneHtml();
    const standalone = !exported.includes("data-yore-text-color") && !exported.includes("var(") && exported.includes("rgb(10, 20, 30)");
    const restored = surface.getHtml() === before;
    host.style.setProperty("--c-accent", "40 50 60");
    const live = getComputedStyle(span).color === "rgb(40, 50, 60)";
    let rejected = false;
    try { surface.setHtml('<span data-yore-text-color="invalid">bad</span>'); } catch { rejected = true; }
    return { imported, standalone, restored, live, atomicRejection: rejected && surface.getHtml() === before };
  } finally { surface.dispose(); host.remove(); }
}

export async function probeRichTypingMarks() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p><sub>ab</sub></p>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor: 1, focus: 1 } } });
    await controller.input({ type: "typing-mark", mark: "superscript", enabled: true });
    await controller.input({ type: "typing-mark", mark: "underline", enabled: true });
    await controller.input({ type: "typing-mark", mark: "strikeThrough", enabled: true });
    const preview = await controller.input({ type: "preedit", text: "字", start: 1, length: 0 });
    const provisional = preview.current.source === source && preview.undo.length === 0;
    const committed = await controller.input({ type: "commit-composition" });
    const script = host.querySelector("sup");
    const scriptPaint = getComputedStyle(script).verticalAlign === "super";
    const decorations = getComputedStyle(host.querySelector("u")).textDecorationLine.includes("underline") && getComputedStyle(host.querySelector("s")).textDecorationLine.includes("line-through");
    const neighbors = [...host.querySelectorAll("sub")].map(el => el.textContent).join("") === "ab";
    const caret = committed.state.selection.anchor === 2 && committed.state.selection.focus === 2;
    const undo = committed.undo.length === 1;
    const restored = await controller.input({ type: "undo" });
    return { provisional, scriptPaint, decorations, neighbors, caret, undo, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichCssDecorationRemoval() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p><a href="https://example.test/" style="text-decoration:underline line-through wavy red !important">ab</a></p>';
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor: 1, focus: 1 } } });
    await controller.input({ type: "typing-mark", mark: "underline", enabled: false });
    const committed = await controller.input({ type: "insert-text", text: "X" });
    const links = [...host.querySelectorAll("a")];
    const target = links.find(link => link.textContent === "X");
    const style = getComputedStyle(target);
    const removed = style.textDecorationLine === "line-through";
    const paintPreserved = style.textDecorationStyle === "wavy" && style.textDecorationColor === "rgb(255, 0, 0)";
    const neighbors = links.filter(link => link !== target).every(link => getComputedStyle(link).textDecorationLine.includes("underline"));
    const linkPreserved = links.length === 3 && links.every(link => link.getAttribute("href") === "https://example.test/");
    const oneUndo = committed.undo.length === 1;
    const restored = await controller.input({ type: "undo" });
    return { removed, paintPreserved, neighbors, linkPreserved, oneUndo, exactSource: restored.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichParagraphDecoration() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = '<p id="paragraph" style="color:red;text-decoration:underline line-through wavy currentColor"><b id="strong" style="color:blue">abcd</b></p>';
  try {
    const initial = await controller.open(source);
    const before = host.querySelector("p").getBoundingClientRect();
    const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor: 3, focus: 1 } } });
    const changed = await controller.apply({ session: controller.session, baseRevision: selected.state.revision, command: { type: "mark", label: "Underline", mark: "underline", enabled: false, range: { from: 1, to: 3 } } });
    const paragraph = host.querySelector("p"), after = paragraph.getBoundingClientRect();
    const children = [...paragraph.children];
    const paragraphPaint = getComputedStyle(paragraph);
    const unselected = children.filter(child => child.tagName === "SPAN");
    const remaining = paragraphPaint.textDecorationLine === "line-through" && paragraphPaint.textDecorationStyle === "wavy";
    const restored = unselected.length === 2 && unselected.every(child => { const style = getComputedStyle(child); return style.textDecorationLine === "underline" && style.textDecorationColor === "rgb(255, 0, 0)" && style.textDecorationStyle === "wavy"; });
    const textColor = [...host.querySelectorAll("b")].every(child => getComputedStyle(child).color === "rgb(0, 0, 255)");
    const selection = getSelection().toString() === "bc" && changed.state.selection.anchor === 3;
    const geometry = before.width === after.width && before.height === after.height;
    const ids = host.querySelectorAll("#paragraph").length === 1 && host.querySelectorAll("#strong").length === 1;
    const undo = await controller.input({ type: "undo" });
    return { remaining, restored, textColor, selection, geometry, ids, exactSource: undo.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}

export async function probeRichDecorationToggle() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const results = [];
  for (const source of ['<p><u>ab</u>cd</p>', '<p>ab<u>cd</u></p>']) {
    for (const backward of [false, true]) {
      const host = document.createElement("div"), reference = document.createElement("div");
      host.className = reference.className = "yore-selectable";
      reference.contentEditable = "true"; reference.innerHTML = source;
      document.body.append(host, reference);
      const controller = new RichEditingController(() => false, async (value, signal) => {
        const projection = await buildRichTextProjection(document, value.root, { signal });
        return () => { projection.install(host); projection.select(getSelection(), value.selection); };
      });
      const painted = root => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), values = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          let underlined = false;
          for (let parent = text.parentElement; parent && parent !== root; parent = parent.parentElement)
            underlined ||= getComputedStyle(parent).textDecorationLine.includes("underline");
          values.push(...Array.from(text.textContent, () => underlined));
        }
        return values;
      };
      try {
        const initial = await controller.open(source);
        const anchor = backward ? 4 : 0, focus = backward ? 0 : 4;
        const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor, focus } } });
        const changed = await controller.input({ type: "format-decoration", mark: "underline" });
        const shared = painted(host);
        const walker = document.createTreeWalker(reference, NodeFilter.SHOW_TEXT), texts = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text);
        reference.focus();
        const first = texts[0], last = texts.at(-1);
        getSelection().setBaseAndExtent(backward ? last : first, backward ? last.length : 0, backward ? first : last, backward ? 0 : last.length);
        const browserBefore = document.queryCommandState("underline");
        document.execCommand("underline");
        const browser = painted(reference);
        results.push({ backward, source, matched: JSON.stringify(shared) === JSON.stringify(browser), shared, browser, browserBefore, confirmedBefore: selected.decorationFormat.underline, oneUndo: changed.undo.length === 1 });
      } finally { await controller.dispose(); host.remove(); reference.remove(); }
    }
  }
  return results;
}

export async function probeRichScriptToggle() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const results = [];
  for (const source of ['<p><sup>ab</sup>cd</p>', '<p>ab<sup>cd</sup></p>', '<p><sub>ab</sub>cd</p>']) {
    for (const backward of [false, true]) {
      const host = document.createElement("div"), reference = document.createElement("div");
      host.className = reference.className = "yore-selectable";
      reference.contentEditable = "true"; reference.innerHTML = source;
      document.body.append(host, reference);
      const controller = new RichEditingController(() => false, async (value, signal) => {
        const projection = await buildRichTextProjection(document, value.root, { signal });
        return () => { projection.install(host); projection.select(getSelection(), value.selection); };
      });
      const painted = root => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), values = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          let superscriptd = false;
          for (let parent = text.parentElement; parent && parent !== root; parent = parent.parentElement)
            superscriptd ||= getComputedStyle(parent).verticalAlign === "super";
          values.push(...Array.from(text.textContent, () => superscriptd));
        }
        return values;
      };
      try {
        const initial = await controller.open(source);
        const anchor = backward ? 4 : 0, focus = backward ? 0 : 4;
        const selected = await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor, focus } } });
        const changed = await controller.input({ type: "format-script", mark: "superscript" });
        const shared = painted(host);
        const walker = document.createTreeWalker(reference, NodeFilter.SHOW_TEXT), texts = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text);
        reference.focus();
        const first = texts[0], last = texts.at(-1);
        getSelection().setBaseAndExtent(backward ? last : first, backward ? last.length : 0, backward ? first : last, backward ? 0 : last.length);
        const browserBefore = document.queryCommandState("superscript");
        document.execCommand("superscript");
        const browser = painted(reference);
        results.push({ backward, source, matched: JSON.stringify(shared) === JSON.stringify(browser), shared, browser, browserBefore, confirmedBefore: selected.scriptFormat.superscript, oneUndo: changed.undo.length === 1 });
      } finally { await controller.dispose(); host.remove(); reference.remove(); }
    }
  }
  return results;
}

export async function probeRichRetainedFormatCommands() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); host.className = "yore-selectable"; document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  const source = "<p>abc</p>";
  try {
    const initial = await controller.open(source);
    await controller.apply({ session: controller.session, baseRevision: initial.state.revision, command: { type: "select", selection: { anchor: 3, focus: 0 } } });
    const operations = [controller.format("bold"), controller.format("formatBlock", "<H2>"), controller.format("justifyCenter"), controller.format("fontName", "monospace"), controller.format("fontSize", "5")];
    const values = await Promise.all(operations), last = values.at(-1);
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT), text = walker.nextNode();
    const style = getComputedStyle(text.parentElement), block = getComputedStyle(host.querySelector("h2"));
    const painted = Number(style.fontWeight) >= 600 && style.fontFamily === "monospace" && block.textAlign === "center";
    const confirmed = last.fontFormat.bold && last.paragraphFormat.tag === "H2" && last.paragraphFormat.alignment === "center";
    const ordered = values.every((value, index) => value.undo.length === index + 1);
    const selected = getSelection().getRangeAt(0).cloneContents().textContent === "abc" && last.state.selection.anchor === 3 && last.state.selection.focus === 0;
    let undone;
    for (let i = 0; i < operations.length; i++) undone = await controller.format("undo");
    return { painted, confirmed, ordered, selected, exactSource: undone.current.source === source };
  } finally { await controller.dispose(); host.remove(); }
}
