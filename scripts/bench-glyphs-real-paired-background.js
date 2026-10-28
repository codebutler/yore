(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const ids = ["help", "stickies", "text", "calendar", "usage", "cards", "mail"];
  for (const [index, id] of ids.entries()) {
    if (!apps.appWindows(id).length) await apps.openApp(id);
    const win = apps.appWindows(id)[0];
    if (!win) throw new Error(`${id} did not open`);
    win.setGeometry({ left: 40 + index * 250, top: 330 });
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return ids.map((id) => ({ id, count: apps.appWindows(id).length }));
})();
