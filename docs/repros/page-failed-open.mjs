// Run via pinned agent-browser eval after desktop readiness in a test profile.
// Uses and repairs only /Home/Documents/Page missing-body verification.
(async () => {
  const files = await import("/sdk/system/files.ts");
  const apps = await import("/sdk/system/apps.ts");
  const { getInstanceWindow } = await import("/sdk/system/windows/mount.ts");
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
})();
