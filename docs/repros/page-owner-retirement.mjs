// Quitting Page saves a queued edit, clears its timer and closes its windows,
// and calls on the retired owner are safe. Renderer-neutral: the browser runs
//   (async()=>(await import('/docs/repros/page-owner-retirement.mjs')).probeOwnerRetirement())()
// and scripts/native/page-repros-gpu.test.ts runs it natively.
// Uses only /Home/Documents/Page persistence verification.
export async function probeOwnerRetirement() {
  const apps = await import("../../sdk/system/apps.ts");
  const files = await import("../../sdk/system/files.ts");
  const { getWindowInstance } = await import("../../sdk/system/windows/internal/window-instance.ts");
  const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
  const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
  const { decodeRichTextDocument, richTextDocumentPolicy } =
    await import("../../sdk/gui/rich-text-codec.ts");
  const app = await apps.loadAppModule("page");
  const path = "/Home/Documents/Page persistence verification";
  await app.openFile({ path });
  const e = getAllInstanceWindows("page")
    .map((w) => getWindowInstance(w, pageWindowInstanceKey))
    .find((e) => e?.path === path && !e.win.isClosed());
  await e.surface.receiveHtml("<p>Retirement saves pending text.</p>");
  e.driver.scheduleSave();
  await apps.quitApp("page");
  e.driver.focus();
  e.driver.scheduleSave();
  await e.driver.flushSave();
  const saved = decodeRichTextDocument(
    (await files.readById(e.id)).body,
    richTextDocumentPolicy(() => false),
  );
  return {
    saved: saved.source === "tree-v1" && saved.html === "<p>Retirement saves pending text.</p>",
    timerCleared: e.saveTimer === null,
    noWindows: apps.appWindows("page").length === 0,
    retiredCallsSafe: true,
  };
}
