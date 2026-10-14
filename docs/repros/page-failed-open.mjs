// A record with no body: Page's open rejects with ENOENT, opens no window and
// leaves the record alone; once repaired, it opens. Renderer-neutral: the
// browser runs it through agent-browser eval
//   (async()=>(await import('/docs/repros/page-failed-open.mjs')).probeFailedOpen())()
// and scripts/native/page-repros-gpu.test.ts runs it on the native desktop.
// Uses and repairs only /Home/Documents/Page missing-body verification.
export async function probeFailedOpen() {
  const files = await import("../../sdk/system/files.ts");
  const apps = await import("../../sdk/system/apps.ts");
  const { getInstanceWindow } = await import("../../sdk/system/windows/mount.ts");
  const path = "/Home/Documents/Page missing-body verification";
  const rec = await files.write(path, { type: "page", creator: "page", body: null });
  const app = await apps.loadAppModule("page");
  let error;
  try {
    await app.openFile({ path });
  } catch (e) {
    error = e;
  }
  const result = {
    rejected: error?.code === "ENOENT",
    noWindow: !getInstanceWindow("page", rec.id),
    unchanged: (await files.readById(rec.id)).body === null,
  };
  await files.writeById(rec.id, { type: "page", creator: "page", body: "<p>Repaired source</p>" });
  await app.openFile({ path });
  result.retryOpened = !!getInstanceWindow("page", rec.id);
  return result;
}
