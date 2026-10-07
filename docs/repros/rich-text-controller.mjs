// Real worker + DOM projection lifecycle. Programmatic, not physical HID/IME.
export async function probeRichController() {
  const { RichEditingController } = await import("../../sdk/gui/internal/rich-text/controller.ts");
  const { buildRichTextProjection } = await import("../../sdk/platform/renderer/dom/rich-text-projection.ts");
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:-10000px;top:0";
  const shadow = container.attachShadow({ mode: "open" });
  const host = document.createElement("div");
  host.contentEditable = "true";
  shadow.append(host);
  document.body.append(container);
  const selection = shadow.getSelection?.() ?? document.getSelection();
  const projections = [];
  let pending = null;
  const owner = new RichEditingController(() => false, async (value, signal) => {
    const projection = await buildRichTextProjection(document, value.root, { signal });
    projections.push({ projection, signal, revision: value.revision });
    if (pending) {
      const hold = pending;
      pending = null;
      hold.started();
      await hold.wait;
    }
    return () => { projection.install(host); host.focus(); projection.select(selection, value.selection); };
  });
  try {
    await owner.open("<p><b>old</b></p>");
    const initial = owner.presented;
    await owner.apply({ session: owner.session, baseRevision: initial.state.revision,
      command: { type: "select", selection: { anchor: 3, focus: 0 } } });
    const typing = ["א", "👩🏽‍💻", "e\u0301"].map((text) => owner.input({ type: "insert-text", text }));
    const checkpoint = owner.flush();
    await Promise.all(typing);
    const saved = await checkpoint;
    const rendered = host.innerHTML === saved.current.html && saved.current.html === "<p><b>א👩🏽‍💻e\u0301</b></p>";
    const echo = projections.at(-1).projection.readSelection(selection).type === "echo";
    const superseded = projections.slice(0, -1).every((entry) => entry.signal.aborted);
    let started, release;
    const prepared = new Promise((resolve) => { started = resolve; });
    const wait = new Promise((resolve) => { release = resolve; });
    pending = { started, wait };
    const next = owner.input({ type: "insert-text", text: "late" }).catch((error) => error);
    await prepared;
    const retainedBeforeClose = owner.committed.current.html.includes("late") && !host.innerHTML.includes("late");
    const disposed = owner.dispose();
    const idempotent = owner.dispose() === disposed;
    release();
    const error = await next;
    await disposed;
    return { rendered, echo, superseded, retainedBeforeClose, idempotent,
      canceled: error === projections.at(-1).signal.reason,
      noLateInstall: host.innerHTML === saved.current.html,
      allRetired: projections.every((entry) => entry.signal.aborted),
    };
  } finally { await owner.dispose(); container.remove(); }
}
