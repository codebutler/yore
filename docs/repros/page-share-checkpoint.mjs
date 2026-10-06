// Cancels before transport creation: no room is joined and no document is sent.
export async function probePageShareSeedCancellation() {
  const { createYoreLink } = await import("../../sdk/net/yorelink/internal/yorelink-doc.ts");
  let release, started, doc;
  const hold = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const collab = createYoreLink({ appId: "yore-page", scheme: "page", createBinding({ ydoc }) {
    doc = ydoc;
    return { async seed() { started(); await hold; } };
  } });
  const startup = collab.startHost({}).catch(error => error);
  await entered;
  let stopped = false;
  const stopping = collab.stopActive().then(() => { stopped = true; });
  await Promise.resolve();
  const waited = !stopped && !doc.isDestroyed;
  release();
  const result = await startup;
  await stopping;
  return { waited, cancelled: result?.name === "AbortError", retired: doc.isDestroyed, stopped };
}
