// Opening and closing Page leaves the source bytes exact; an edit saves on
// close, keeps the record's id and reopens as saved. Renderer-neutral: the
// browser runs
//   (async()=>(await import('/docs/repros/page-persistence.mjs')).probePersistence())()
// and scripts/native/page-repros-gpu.test.ts runs it natively.
// Writes only /Home/Documents/Page persistence verification.
export async function probePersistence() {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const windows = await import("../../sdk/system/windows.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { decodeRichTextDocument, richTextDocumentPolicy } =
    await import("../../sdk/gui/rich-text-codec.ts");
  const path = "/Home/Documents/Page persistence verification";
  const original = "<P title='source quoting'>Unchanged &amp; exact</P>";
  const record = await files.write(path, { type: "page", creator: "page", body: original });
  const app = await apps.loadAppModule("page");
  await app.openFile({ path });
  const entry = () =>
    getAllInstanceWindows("page")
      .map((w) => getWindowInstance(w, pageWindowInstanceKey))
      .find((e) => e?.id === record.id && !e.win.isClosed());
  let e = entry();
  if (!e) throw Error("Missing Page owner");
  await e.driver.flushSave();
  const unchanged = (await files.readById(record.id)).body === original;
  const closed = await windows.closeWindow(e.win);
  await app.openFile({ path });
  e = entry();
  await e.surface.receiveHtml("<p>Edited אבג 👩🏽‍💻</p>");
  const expected = e.surface.getHtml();
  e.driver.scheduleSave();
  const editedClosed = await windows.closeWindow(e.win);
  const saved = await files.readById(record.id);
  const decoded = decodeRichTextDocument(saved.body, richTextDocumentPolicy(() => false));
  await app.openFile({ path });
  e = entry();
  return {
    unchanged,
    closed,
    editedClosed,
    idPreserved: saved.id === record.id,
    exactSaved: decoded.source === "tree-v1" && decoded.html === expected,
    reopened: e.surface.getHtml() === expected,
    body: saved.body,
  };
}
