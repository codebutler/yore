// Mounted shared worker + the existing DOM rich surface. Input is deliberately
// sent through the shared port; native browser editing remains disabled here.
export async function probeMountedRichSurface() {
  const { RecordingRenderer } = await import("../../sdk/gui/widget-kernel.ts");
  const { RichTextEditor } = await import("../../sdk/gui/internal/widgets/rich-text-editor.ts");
  const { UiEnvironment } = await import("../../sdk/platform/ui-environment.ts");
  const { UiKeyboard } = await import("../../sdk/platform/ui-keyboard.ts");
  const { ManualUiScheduler } = await import("../../sdk/platform/ui-scheduler.ts");
  const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
  const { RichTextSurface } = await import("../../sdk/platform/renderer/dom/rich-text.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const renderer = new RecordingRenderer(), keyboard = new UiKeyboard(), scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment({
    geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
    preferences: { read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }), subscribe: () => () => {} },
    keyboard, scheduler, assets: { read: async () => new Uint8Array() }, fonts: { ready: async () => {} }, links: { open: () => {} },
  }, (root, owner, options) => root.mount(renderer, "rich-surface", owner, options), () => { keyboard.dispose(); scheduler.dispose(); });
  const editor = new RichTextEditor("word-processor"), mount = environment.mount(editor);
  const host = document.createElement("div"); document.body.append(host);
  const surface = new RichTextSurface(host, { className: "yore-selectable", contentCss: "", policy: wordProcessorPolicy(() => false) });
  surface.setHtml("<p>previous</p>");
  surface.attachSharedOwner();
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const preparing = new Promise(resolve => { entered = resolve; });
  let first = true;
  const port = renderer.mounts[0].inputs.attachRichEditing(editor.id, async (value, signal) => {
    const commit = await surface.preparePresentation(value, signal);
    if (first) { first = false; entered(); await held; }
    return commit;
  });
  try {
    const opening = port.open('<p><b>abc</b></p>');
    await preparing;
    const preparedDetached = surface.contentHost().innerHTML === "<p>previous</p>" && surface.contentHost().contentEditable === "false";
    release();
    await opening;
    const echo = surface.readSharedSelection() === null;
    const content = surface.contentHost(), text = content.querySelector("b").firstChild;
    surface.releaseSharedSelectionEcho();
    getSelection().setBaseAndExtent(text, 2, text, 0);
    const observed = surface.readSharedSelection();
    await port.apply({ session: port.session, baseRevision: observed.revision, command: { type: "select-tree", selection: observed.selection } });
    const changed = await port.input({ type: "insert-text", text: "X" });
    const rendered = content.textContent === "Xc" && changed.current.html === '<p><b>Xc</b></p>';
    const selected = changed.state.selection.anchor === 1 && changed.state.selection.focus === 1 && surface.readSharedSelection() === null;
    let mutationsRejected = 0;
    for (const mutate of [() => surface.setHtml("wrong"), () => surface.format("bold"), () => surface.replaceRange({ from: 0, to: 1 }, "wrong"), () => surface.getHtml()]) {
      try { mutate(); } catch (error) { if (String(error).includes("shared owner")) mutationsRejected++; }
    }
    const browserDisabled = content.contentEditable === "false";
    mount.unmount();
    const stale = String(await port.input({ type: "insert-text", text: "late" }).catch(error => error)).includes("retired");
    await environment.retirement.settled();
    return { preparedDetached, echo, rendered, selected, mutationsRejected: mutationsRejected === 4, browserDisabled, stale, finalBytes: changed.current.source === '<p><b>Xc</b></p>' };
  } finally { release(); surface.dispose(); environment.dispose(); await environment.retirement.settled(); host.remove(); }
}
