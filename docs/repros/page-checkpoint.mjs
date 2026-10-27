// Real Page/VFS journey with an injected delayed editor checkpoint. This tests
// application awaiting/order, not worker rendering or physical input acceptance.
export async function probePageCheckpoint() {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const windows = await import("../../sdk/system/windows.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { decodeRichTextDocument, richTextDocumentPolicy } =
    await import("../../sdk/gui/rich-text-codec.ts");
  const savedHtml = async (id) => {
    const decoded = decodeRichTextDocument(
      (await files.readById(id)).body,
      richTextDocumentPolicy(() => false),
    );
    return decoded.source === "tree-v1" ? decoded.html : null;
  };
  const path = "/Home/Documents/Page checkpoint verification";
  const original = "<P>Original &amp; exact</P>";
  const record = await files.write(path, { type: "page", creator: "page", body: original });
  const app = await apps.loadAppModule("page");
  await app.openFile({ path });
  const entry = () => getAllInstanceWindows("page")
    .map((win) => getWindowInstance(win, pageWindowInstanceKey))
    .find((value) => value?.id === record.id && !value.win.isClosed());
  let e = entry();
  const editor = e.surface;
  const checkpoint = editor.checkpointTree.bind(editor);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let count = 0;
  editor.checkpointTree = () => {
    const captured = checkpoint();
    return ++count === 1 ? held.then(() => captured) : captured;
  };
  let first, second;
  try {
    await editor.receiveHtml("<p>First</p>");
    first = e.driver.flushSave();
    await editor.receiveHtml("<p>Second אבג 👩🏽‍💻</p>");
    second = e.driver.flushSave();
    const heldBytes = (await files.readById(record.id)).body === original;
    release();
    await Promise.all([first, second]);
    const ordered = (await savedHtml(record.id)) === "<p>Second אבג 👩🏽‍💻</p>";
    const failure = { kind: "checkpoint failed" };
    editor.checkpointTree = () => Promise.reject(failure);
    await editor.receiveHtml("<p>Retry</p>");
    const caught = await e.driver.flushSave().catch((error) => error);
    const unchangedOnFailure = (await savedHtml(record.id)) === "<p>Second אבג 👩🏽‍💻</p>";
    let releaseClose;
    const closeHold = new Promise((resolve) => { releaseClose = resolve; });
    editor.checkpointTree = () => { const captured = checkpoint(); return closeHold.then(() => captured); };
    let closed = false;
    const closing = windows.closeWindow(e.win).then((value) => { closed = true; return value; });
    await files.readById(record.id);
    const closeWaited = !closed && !!entry();
    releaseClose();
    const closedResult = await closing;
    await app.openFile({ path });
    e = entry();
    return { heldBytes, ordered, exactFailure: caught === failure, unchangedOnFailure,
      closeWaited, closed: closedResult,
      reopened: e.surface.getHtml() === "<p>Retry</p>",
      persisted: (await savedHtml(record.id)) === "<p>Retry</p>",
    };
  } finally {
    editor.checkpointTree = checkpoint;
    release();
    await Promise.allSettled([first, second]);
  }
}

export async function probePageExportCheckpoint() {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { richTextToMarkdown } = await import("../../sdk/gui/rich-text-export.ts");
  const path = "/Home/Documents/Page export checkpoint verification";
  const record = await files.write(path, { type: "page", creator: "page", body: "<p><b>Captured</b></p>" });
  const app = await apps.loadAppModule("page");
  await app.openFile({ path });
  const entry = getAllInstanceWindows("page").map(win => getWindowInstance(win, pageWindowInstanceKey))
    .find(value => value?.id === record.id && !value.win.isClosed());
  const surface = entry.surface;
  const html = surface.checkpointStandaloneHtml(), tree = surface.checkpointTree();
  await surface.receiveHtml("<p>Later</p>");
  return { htmlCaptured: (await html).includes("<b>Captured</b>"),
    markdownCaptured: richTextToMarkdown(await tree) === "**Captured**\n",
    laterEditRetained: surface.getHtml() === "<p>Later</p>" };
}

// Delayed/failing load receipts through the production Page open path.
export async function probePageLoadReceipt() {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { RichTextEditor } = await import("../../sdk/gui/internal/widgets/rich-text-editor.ts");
  const originalLoad = RichTextEditor.prototype.loadHtml;
  const source = "<P>Awaited load receipt</P>";
  const path = "/Home/Documents/Page load receipt verification";
  const record = await files.write(path, { type: "page", creator: "page", body: source });
  const app = await apps.loadAppModule("page");
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  RichTextEditor.prototype.loadHtml = async function(html) {
    const admitted = await originalLoad.call(this, html);
    entered();
    await held;
    return admitted;
  };
  let opening;
  try {
    let opened = false;
    opening = app.openFile({ path }).then(() => { opened = true; });
    await started;
    const waited = !opened;
    const untouched = (await files.readById(record.id)).body === source;
    release();
    await opening;
    const entry = getAllInstanceWindows("page").map(win => getWindowInstance(win, pageWindowInstanceKey)).find(value => value?.id === record.id && !value.win.isClosed());
    await entry.driver.flushSave();
    const baselinePreserved = (await files.readById(record.id)).body === source;
    const failure = { kind: "load receipt failure" };
    RichTextEditor.prototype.loadHtml = () => Promise.reject(failure);
    const failedPath = "/Home/Documents/Page failed load receipt verification";
    const failedRecord = await files.write(failedPath, { type: "page", creator: "page", body: source });
    const caught = await app.openFile({ path: failedPath }).catch(error => error);
    const noFailedWindow = !getAllInstanceWindows("page").some(win => getWindowInstance(win, pageWindowInstanceKey)?.id === failedRecord.id && !win.isClosed());
    return { waited, untouched, baselinePreserved, exactFailure: caught === failure, noFailedWindow, failedBytesPreserved: (await files.readById(failedRecord.id)).body === source };
  } finally {
    RichTextEditor.prototype.loadHtml = originalLoad;
    release();
    await Promise.allSettled([opening]);
  }
}
