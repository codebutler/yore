(async () => {
  const apps = await import("/sdk/system/apps.ts");
  const canvas = document.querySelector("#yore-skia-desktop");
  if (!canvas) throw new Error("Skia canvas missing");
  const find = (node) => {
    if (node.state?.content?.text === "Next Tip") return node;
    for (const child of node.childNodes) {
      const result = find(child);
      if (result) return result;
    }
    return null;
  };
  const quantile = (values, proportion) => {
    const ordered = [...values].sort((a, b) => a - b);
    return +(ordered[Math.ceil(proportion * ordered.length) - 1] ?? 0).toFixed(3);
  };
  const results = [];
  for (const enabled of [false, true]) {
    if (apps.appWindows("tips").length) await apps.quitApp("tips");
    localStorage.setItem("yore.apps.frameMailbox", enabled ? "1" : "0");
    await apps.openApp("tips");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const win = apps.appWindows("tips")[0];
    const button = find(win);
    if (!button) throw new Error("Next Tip missing");
    const stats = globalThis.yoreAppWorkers.handles.get("tips")?.stats;
    if (!stats) throw new Error("Tips worker missing");
    const click = () => {
      win.activate();
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "n", code: "KeyN", bubbles: true }));
    };
    for (let i = 0; i < 150; i++) {
      const before = stats.workerFlushes.length;
      click();
      const deadline = performance.now() + 1000;
      while (stats.workerFlushes.length === before && performance.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 2));
      if (stats.workerFlushes.length === before) throw new Error(`Tips click ${i} not handled`);
      await new Promise((resolve) => setTimeout(resolve, 8));
      if (i === 49) stats.workerFlushes.length = 0;
    }
    const values = stats.workerFlushes.slice(-100);
    results.push({
      enabled,
      count: values.length,
      flushP50: quantile(values, 0.5),
      flushP95: quantile(values, 0.95),
      mailboxWins: stats.frameMailboxWins,
      mailboxEnabled: stats.frameMailboxEnabled,
    });
  }
  globalThis.__tipsMailboxFlushLast = results;
  return results;
})();
