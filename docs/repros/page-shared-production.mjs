// Production Page attachment, driven through the pinned agent-browser CLI.
// Run prepare(), then `keyboard type 'Typed '`, then finish(). This is browser
// automation evidence; it does not establish physical HID or OS IME acceptance.
// prepare() and finish() are renderer-neutral; the native half types the same
// text with SDL events (scripts/native/page-repros-gpu.test.ts).
const path = "/Home/Documents/Shared production journey";
const original = "<P>Original &amp; exact</P>";

async function entry(id) {
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  return getAllInstanceWindows("page")
    .map(win => getWindowInstance(win, pageWindowInstanceKey))
    .find(value => value?.id === id && !value.win.isClosed());
}

export async function prepare() {
  const apps = await import("../../sdk/system/apps.ts");
  await apps.quitApp("page");
  const files = await import("../../sdk/system/files.ts");
  const record = await files.write(path, { type: "page", creator: "page", body: original });
  await (await apps.loadAppModule("page")).openFile({ path });
  const page = await entry(record.id);
  if (!page || page.surface.getHtml() !== original || page.surface.history() === null)
    throw new Error("Production Page did not admit the shared source baseline");
  page.surface.focus();
  return { id: record.id, original };
}

export async function finish(id) {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const { decodeRichTextDocument, richTextDocumentPolicy } =
    await import("../../sdk/gui/rich-text-codec.ts");
  const page = await entry(id);
  await page.driver.flushSave();
  const expected = "<p>Typed Original &amp; exact</p>";
  const saved = decodeRichTextDocument(
    (await files.readById(id)).body,
    richTextDocumentPolicy(() => false),
  );
  const checks = {
    typed: page.surface.getHtml() === expected,
    saved: saved.source === "tree-v1" && saved.html === expected,
  };
  const count = page.surface.history().undo.length;
  for (let i = 0; i < count; i++) await page.surface.historyAction("undo");
  checks.exactUndo = page.surface.getHtml() === original;
  for (let i = 0; i < count; i++) await page.surface.historyAction("redo");
  checks.redo = page.surface.getHtml() === expected;
  await page.driver.flushSave();
  await apps.quitApp("page");
  checks.retired = !(await entry(id));
  await (await apps.loadAppModule("page")).openFile({ path });
  const reopened = await entry(id);
  checks.freshOwner = reopened !== page && reopened.surface !== page.surface;
  checks.reopened = reopened.surface.getHtml() === expected;
  checks.newHistory = reopened.surface.history().undo.length === 0;
  checks.identity = reopened.id === id;
  if (Object.values(checks).some(value => !value))
    throw new Error(`Shared Page journey failed: ${JSON.stringify(checks)}`);
  return checks;
}

// Synthetic unsupported browser intention, not physical keyboard evidence.
// The real Page notification should read "Could not apply the editor operation."
export async function rejectInput(id) {
  const page = await entry(id);
  const original = page.surface.getHtml();
  const history = JSON.stringify(page.surface.history());
  let received;
  const failure = new Promise(resolve => { received = resolve; });
  page.surface.onError(received);
  function receiver(root) {
    for (const node of root.querySelectorAll("*")) {
      if (node.getAttribute("aria-label") === "Rich text input") return node;
      if (node.shadowRoot) {
        const found = receiver(node.shadowRoot);
        if (found) return found;
      }
    }
  }
  const input = receiver(document);
  if (!input) throw new Error("Missing rich input receiver");
  const event = new InputEvent("beforeinput", {
    inputType: "insertTranspose", bubbles: true, cancelable: true, composed: true,
  });
  input.dispatchEvent(event);
  const error = await failure;
  const checks = {
    prevented: event.defaultPrevented,
    error: error.message === "Unsupported rich text browser input: insertTranspose",
    unchanged: page.surface.getHtml() === original,
    history: JSON.stringify(page.surface.history()) === history,
  };
  if (Object.values(checks).some(value => !value))
    throw new Error(`Shared input failure probe failed: ${JSON.stringify(checks)}`);
  return checks;
}
