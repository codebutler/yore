(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const ids = ["help", "stickies", "text", "calendar", "usage", "cards", "mail"];
  for (const [index, id] of ids.entries()) {
    if (!apps.appWindows(id).length) await apps.openApp(id);
    const win = apps.appWindows(id)[0];
    if (!win) throw new Error(`${id} did not open`);
    win.setGeometry({ left: 40 + index * 250, top: 330, width: 280, height: 320 });
    if (win.frame().top < 200) throw new Error(`${id} overlaps the Glyphs click row`);
    for (const extra of apps.appWindows(id).slice(1)) extra.setVisibility(false);
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return ids.map((id) => ({ id, count: apps.appWindows(id).length }));
})();
