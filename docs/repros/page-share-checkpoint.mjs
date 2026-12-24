// YoreLink's Page binding: seed cancellation and remote receipt. The first is
// renderer-neutral and also runs natively
// (scripts/native/page-repros-gpu.test.ts); probeRichReceiveDocument checks
// the DOM projection. Browser: docs/repros/page-repros-browser.ts.
// Cancels before transport creation: no room is joined and no document is sent.
export async function probePageShareSeedCancellation() {
  const { createYoreLink } = await import("../../sdk/net/yorelink/internal/yorelink-doc.ts");
  let release, started, doc;
  const hold = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const collab = createYoreLink({ appId: "yore-page", scheme: "page", createBinding({ ydoc }) {
    doc = ydoc;
    return { async seed() { started(); await hold; } };
  } });
  const startup = collab.startHost({}).catch(error => error);
  await entered;
  let stopped = false;
  const stopping = collab.stopActive().then(() => { stopped = true; });
  await Promise.resolve();
  const waited = !stopped && !doc.isDestroyed;
  release();
  const result = await startup;
  await stopping;
  return { waited, cancelled: result?.name === "AbortError", retired: doc.isDestroyed, stopped };
}

export async function probeRichReceiveDocument() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const host = document.createElement("div"); document.body.append(host);
  const controller = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    return () => { projection.install(host); projection.select(getSelection(), value.selection); };
  });
  try {
    await controller.open("<P>local</P>");
    const typed = await controller.input({ type: "insert-text", text: "X" });
    const selected = await controller.apply({ session: controller.session, baseRevision: typed.state.revision,
      command: { type: "select", selection: { anchor: 5, focus: 1 } } });
    const received = await controller.apply({ session: controller.session, baseRevision: selected.state.revision,
      command: { type: "receive-document", source: "<P>xy<script>bad()</script></P>" } }, true);
    const rendered = host.innerHTML === "<p>xy</p>";
    const baseline = received.undo.length === 0 && received.redo.length === 0;
    const selection = received.state.selection.anchor === 2 && received.state.selection.focus === 1;
    const stale = await controller.apply({ session: controller.session, baseRevision: selected.state.revision,
      command: { type: "receive-document", source: "stale" } }).catch(error => error);
    const unchanged = host.innerHTML === "<p>xy</p>";
    const undone = await controller.input({ type: "undo" });
    return { rendered, baseline, selection, stale: stale.message.includes("stale base revision"), unchanged,
      undoPreservesRemote: undone.current.source === received.current.source };
  } finally { await controller.dispose(); host.remove(); }
}
