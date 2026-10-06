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
