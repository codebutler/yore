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

// Real Yjs binding with held editor checkpoints; no transport or OS services.
export async function probePageSharePublication() {
  const { Y } = await import("../../vendor/yjs/yjs.mjs");
  const { createPageBinding } = await import("../../apps/page/share-binding.ts");
  const { applyTextDiff } = await import("../../sdk/net/yorelink/internal/text-diff.ts");
  const doc = new Y.Doc(), releases = [];
  let current = "";
  const binding = createPageBinding(doc, {
    collabRead: () => current,
    collabCheckpoint: () => new Promise(resolve => releases.push(resolve)),
    collabWrite: html => { current = html; },
  }, applyTextDiff);
  try {
    binding.observe();
    const first = binding.push(), second = binding.push();
    releases[1]("second"); await Promise.resolve();
    const waited = doc.getText("html").toString() === "";
    releases[0]("first"); await first; await second;
    const ordered = doc.getText("html").toString() === "second";
    const stale = binding.push().catch(error => error);
    doc.getText("html").insert(0, "remote "); releases[2]("stale");
    const rejected = (await stale).message.includes("superseded");
    const remote = current === "remote second" && doc.getText("html").toString() === current;
    const late = binding.push().catch(error => error);
    let stopped = false;
    const stopping = binding.unobserve().then(() => { stopped = true; });
    await Promise.resolve(); const retirementWaited = !stopped;
    releases[3]("late"); const retired = (await late).message.includes("retired");
    await stopping;
    return { waited, ordered, rejected, remote, retirementWaited, retired, unchanged: doc.getText("html").toString() === "remote second" };
  } finally { await binding.unobserve(); doc.destroy(); }
}
