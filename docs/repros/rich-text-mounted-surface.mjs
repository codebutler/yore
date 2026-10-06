// Mounted shared worker + the existing DOM rich surface. Input is deliberately
// sent through the shared port; native browser editing remains disabled here.
export async function probeMountedRichSurface(inputJourney = false) {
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
  let interactive = false;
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
    if (inputJourney) {
      const failures = [];
      surface.attachSharedInput(port, error => failures.push(error));
      surface.focus();
      if (inputJourney === "interactive") {
        interactive = true;
        Object.assign(host.style, { position: "fixed", left: "80px", top: "80px", width: "500px", minHeight: "160px", padding: "20px", zIndex: "2147483647", background: "white", color: "black", font: "18px serif" });
        globalThis.richInputProbe = { surface, port, host, failures,
          async dispose() { surface.dispose(); environment.dispose(); await environment.retirement.settled(); host.remove(); delete globalThis.richInputProbe; } };
        return { ready: true };
      }
      const receiver = host.querySelector('textarea[aria-label="Rich text input"]');
      if (inputJourney === "navigation") {
        const cases = [
          { text: "abcd", at: 2, right: false, extend: false },
          { text: "abcd", at: 1, right: true, extend: true },
          { text: "a👩🏽‍💻b", at: 1, right: true, extend: false },
          { text: "a👩🏽‍💻b", at: 8, right: false, extend: true },
          { text: "abc אבג def", at: 5, right: true, extend: false },
          { text: "abc אבג def", at: 5, right: false, extend: true },
        ];
        const comparisons = [];
        for (const c of cases) {
          let value = await port.flush();
          value = await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "receive-document", source: `<p>${c.text}</p>` } });
          await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "select-tree", selection: { anchor: { path: [0,0], offset: c.at }, focus: { path: [0,0], offset: c.at } } } });
          const reference = document.createElement("div"); reference.contentEditable = "true"; reference.className = "yore-selectable"; reference.innerHTML = `<p>${c.text}</p>`; document.body.append(reference);
          let expected;
          try {
            reference.focus(); const text = reference.firstChild.firstChild;
            getSelection().setBaseAndExtent(text, c.at, text, c.at);
            getSelection().modify(c.extend ? "extend" : "move", c.right ? "right" : "left", "character");
            expected = { anchor: getSelection().anchorOffset, focus: getSelection().focusOffset };
          } finally { reference.remove(); }
          surface.focus();
          receiver.dispatchEvent(new KeyboardEvent("keydown", { key: c.right ? "ArrowRight" : "ArrowLeft", shiftKey: c.extend, bubbles: true, cancelable: true }));
          await surface.flushSharedInput();
          const actual = (await port.flush()).state.selection;
          comparisons.push({ expected, actual, same: actual.anchor === expected.anchor && actual.focus === expected.focus });
        }
        return { comparisons, allMatch: comparisons.every(c => c.same), noFailures: failures.length === 0 };
      }
      const before = (inputType, data = null) => receiver.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }));
      const composition = (phase, data) => receiver.dispatchEvent(new CompositionEvent(`composition${phase}`, { data, bubbles: true }));
      const prevented = !before("insertText", "Y");
      await surface.flushSharedInput();
      const typed = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("update", "仮"); composition("end", "字");
      before("insertText", "字"); // Browser engines may follow compositionend with committed input.
      await surface.flushSharedInput();
      const composed = (await port.flush()).current.html === '<p><b>XY字c</b></p>';
      before("historyUndo"); await surface.flushSharedInput();
      const oneUndo = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("update", "消"); composition("end", "");
      await surface.flushSharedInput();
      const cancelled = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("end", "終");
      await surface.flushSharedInput();
      const noUpdate = (await port.flush()).current.html === '<p><b>XY終c</b></p>';
      receiver.value = "Z";
      receiver.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "Z", bubbles: true }));
      await surface.flushSharedInput();
      const uncancelable = (await port.flush()).current.html === '<p><b>XY終Zc</b></p>' && receiver.value === "";
      surface.setEditable(false);
      const readOnly = receiver.readOnly;
      const cleanView = content.querySelector("textarea") === null && content.contentEditable === "false";
      return { prevented, typed, composed, oneUndo, cancelled, noUpdate, uncancelable, readOnly, cleanView, noFailures: failures.length === 0 };
    }
    mount.unmount();
    const stale = String(await port.input({ type: "insert-text", text: "late" }).catch(error => error)).includes("retired");
    await environment.retirement.settled();
    return { preparedDetached, echo, rendered, selected, mutationsRejected: mutationsRejected === 4, browserDisabled, stale, finalBytes: changed.current.source === '<p><b>Xc</b></p>' };
  } finally { if (!interactive) { release(); surface.dispose(); environment.dispose(); await environment.retirement.settled(); host.remove(); } }
}
