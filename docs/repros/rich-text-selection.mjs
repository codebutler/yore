// Real worker -> structural DOM projection -> shadow-root selection checks.
export async function probeRichSelection() {
  const { RichEditingWorker } = await import("../../sdk/gui/internal/rich-text/worker-client.ts");
  const { buildRichTextProjection } =
    await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const { buildOffsetMap } = await import("../../sdk/platform/text-offsets.ts");
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:-10000px;top:0";
  document.body.append(container);
  const shadow = container.attachShadow({ mode: "open" });
  const host = document.createElement("div");
  host.contentEditable = "true";
  shadow.append(host);
  const selection = shadow.getSelection?.() ?? document.getSelection();
  let checks = 0,
    normalizations = 0;
  const failures = [];
  const isEmbed = (node) => node.nodeType === 1 && node.matches("svg.fancytext,img.clipart");
  try {
    for (const source of [
      "",
      "<p><b>ab</b>cd</p>",
      '<p>א👩🏽‍💻<svg class="fancytext"><text>opaque</text></svg>z</p>',
      "<p>a</p><p>b</p>",
    ]) {
      const owner = new RichEditingWorker(() => false);
      try {
        let snapshot = await owner.open(source);
        const cancellation = new AbortController();
        const projection = await buildRichTextProjection(document, snapshot.presentation.root, {
          signal: cancellation.signal,
        });
        projection.install(host);
        host.focus();
        const map = buildOffsetMap(host, { isEmbed });
        const reference = document.createElement("div");
        reference.contentEditable = "true";
        reference.append(...new DOMParser().parseFromString(source, "text/html").body.childNodes);
        shadow.append(reference);
        const referenceMap = buildOffsetMap(reference, { isEmbed });
        for (let anchor = 0; anchor <= snapshot.state.text.length; anchor++)
          for (let focus = 0; focus <= snapshot.state.text.length; focus++) {
            snapshot = await owner.apply({
              session: owner.session,
              baseRevision: snapshot.state.revision,
              command: { type: "select", selection: { anchor, focus } },
            });
            const bias = (position) =>
              anchor === focus ? "end" : position === Math.min(anchor, focus) ? "start" : "end";
            const a = referenceMap.pointAt(anchor, bias(anchor)),
              f = referenceMap.pointAt(focus, bias(focus));
            reference.focus();
            selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
            const expected = {
              anchor: referenceMap.offsetOf(selection.anchorNode, selection.anchorOffset),
              focus: referenceMap.offsetOf(selection.focusNode, selection.focusOffset),
            };
            if (expected.anchor !== anchor || expected.focus !== focus) normalizations++;
            host.focus();
            projection.select(selection, snapshot.selection);
            const actual = {
              anchor: map.offsetOf(selection.anchorNode, selection.anchorOffset),
              focus: map.offsetOf(selection.focusNode, selection.focusOffset),
            };
            checks++;
            if (projection.readSelection(selection).type !== "echo")
              failures.push({ source, anchor, focus, lostEcho: true });
            projection.releaseSelectionEcho();
            const observed = projection.readSelection(selection);
            if (observed.type !== "selection") failures.push({ source, lostUserSelection: true });
            else {
              const selected = await owner.apply({
                session: owner.session, baseRevision: snapshot.state.revision,
                command: { type: "select-tree", selection: observed.selection },
              });
              if (selected.state.selection.anchor !== actual.anchor || selected.state.selection.focus !== actual.focus)
                failures.push({ source, incorrectObservation: true });
              // Keep the requested logical snapshot for the independent reference
              // assertions below, but advance its revision for the next request.
              snapshot = { ...snapshot, state: { ...snapshot.state, revision: selected.state.revision } };
            }
            if (
              actual.anchor !== expected.anchor ||
              actual.focus !== expected.focus ||
              snapshot.state.selection.anchor !== anchor ||
              snapshot.state.selection.focus !== focus
            )
              failures.push({ source, anchor, focus, actual, expected });
          }
        reference.focus();
        selection.selectAllChildren(reference);
        checks++;
        if (projection.readSelection(selection).type !== "outside")
          failures.push({ source, acceptedOutsideSelection: true });
        host.focus();
        projection.select(selection, snapshot.selection);
        reference.remove();
        const before = {
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
        };
        let rejected = false;
        try {
          projection.select(selection, {
            anchor: snapshot.selection.anchor,
            focus: { path: [999], offset: 0 },
          });
        } catch {
          rejected = true;
        }
        checks++;
        if (
          !rejected ||
          selection.anchorNode !== before.anchorNode ||
          selection.anchorOffset !== before.anchorOffset ||
          selection.focusNode !== before.focusNode ||
          selection.focusOffset !== before.focusOffset
        )
          failures.push({ source, invalidChangedSelection: true });
        const foreign = document.createTextNode("foreign");
        host.append(foreign);
        selection.setBaseAndExtent(foreign, 1, foreign, 2);
        let unowned;
        try { projection.readSelection(selection); } catch (error) { unowned = error.message; }
        checks++;
        if (unowned !== "Rich selection targets an unowned node")
          failures.push({ source, unowned });
        foreign.remove();
        const reason = { kind: "owner retired" };
        cancellation.abort(reason);
        let caught;
        try {
          projection.select(selection, snapshot.selection);
        } catch (error) {
          caught = error;
        }
        checks++;
        if (caught !== reason) failures.push({ source, lostCancellation: true });
        for (const read of [() => projection.readSelection(selection), () => projection.releaseSelectionEcho()]) {
          let error;
          try { read(); } catch (caught) { error = caught; }
          checks++;
          if (error !== reason) failures.push({ source, lateSelectionFeedback: true });
        }
      } finally {
        await owner.dispose();
      }
    }
    return {
      checks,
      normalizations,
      failureCount: failures.length,
      failures: failures.slice(0, 30),
    };
  } finally {
    container.remove();
  }
}
