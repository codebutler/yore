// Programmatic browser owner test; use a ready isolated agent-browser session.
// Uses only /Home/Documents/Page persistence verification.
(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const files = await import("/sdk/system/files.ts");
  const { getWindowInstance } = await import("/sdk/system/windows/internal/window-instance.ts");
  const { getAllInstanceWindows } = await import("/sdk/system/windows/mount.ts");
  const { pageWindowInstanceKey } = await import("/apps/page/driver.ts");
  const app = await apps.loadAppModule("page");
  const path = "/Home/Documents/Page persistence verification";
  await app.openFile({ path });
  const e = getAllInstanceWindows("page")
    .map((w) => getWindowInstance(w, pageWindowInstanceKey))
    .find((e) => e?.path === path && !e.win.isClosed());
  e.surface.setHtml("<p>Retirement saves pending text.</p>");
  e.driver.scheduleSave();
  await apps.quitApp("page");
  e.driver.focus();
  e.driver.scheduleSave();
  await e.driver.flushSave();
  return {
    saved: (await files.readById(e.id)).body === "<p>Retirement saves pending text.</p>",
    timerCleared: e.saveTimer === null,
    noWindows: apps.appWindows("page").length === 0,
    retiredCallsSafe: true,
  };
})();
