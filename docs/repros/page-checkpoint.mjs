// Real Page/VFS journey with an injected delayed editor checkpoint. This tests
// application awaiting/order, not worker rendering or physical input acceptance.
export async function probePageCheckpoint() {
  const files = await import("/sdk/system/files.ts");
  const apps = await import("/sdk/system/apps.ts");
  const windows = await import("/sdk/system/windows.ts");
  const { getAllInstanceWindows } = await import("/sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("/sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("/apps/page/driver.ts");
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
  const checkpoint = editor.checkpointHtml.bind(editor);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let count = 0;
  editor.checkpointHtml = () => {
    const captured = checkpoint();
    return ++count === 1 ? held.then(() => captured) : captured;
  };
  let first, second;
  try {
    editor.setHtml("<p>First</p>");
    first = e.driver.flushSave();
    editor.setHtml("<p>Second אבג 👩🏽‍💻</p>");
    second = e.driver.flushSave();
    const heldBytes = (await files.readById(record.id)).body === original;
    release();
    await Promise.all([first, second]);
    const ordered = (await files.readById(record.id)).body === "<p>Second אבג 👩🏽‍💻</p>";
    const failure = { kind: "checkpoint failed" };
    editor.checkpointHtml = () => Promise.reject(failure);
    editor.setHtml("<p>Retry</p>");
    const caught = await e.driver.flushSave().catch((error) => error);
    const unchangedOnFailure = (await files.readById(record.id)).body === "<p>Second אבג 👩🏽‍💻</p>";
    let releaseClose;
    const closeHold = new Promise((resolve) => { releaseClose = resolve; });
    editor.checkpointHtml = () => { const captured = checkpoint(); return closeHold.then(() => captured); };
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
      persisted: (await files.readById(record.id)).body === "<p>Retry</p>",
    };
  } finally {
    editor.checkpointHtml = checkpoint;
    release();
    await Promise.allSettled([first, second]);
  }
}
