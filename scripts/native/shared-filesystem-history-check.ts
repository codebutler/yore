import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import type { UserFsBackend } from "../../sdk/system/files/internal/user-fs-contract.ts";

/** Same behavioral journey for real IndexedDB and Bun SQLite, with no host imports. */
export async function checkSharedFileHistory(fs: UserFsBackend) {
  const checks: string[] = [];
  const check = (name: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    checks.push(name);
  };
  await fs.init();
  const folder = `/history-${crypto.randomUUID()}`;
  await fs.mkdir(folder);
  const file = await fs.write(folder + "/drawing", {
    type: "file",
    body: "before",
    forks: { rsrc: new Blob([new Uint8Array([0, 255, 17])]) },
  });
  const session = await fs.beginSessionById(file.id, {
    app: "brush",
    participants: [{ name: "Ada", pubkey: "ada" }],
  });
  check("session opens explicitly", session.implicit, false);
  const initial = await fs.listVersionsById(file.id);
  check(
    "opening captures content",
    initial.map((v) => v.reason),
    ["open"],
  );
  await fs.patchById(file.id, { body: "edit one" }, { session: session.sid });
  await fs.patchById(file.id, { body: "edit two" }, { session: session.sid });
  const named = requiredFixtureValue(
    await fs.checkpointById(file.id, "Keep this"),
    'Expected fixture value: (await fs.checkpointById(file.id, "Keep this"))',
  );
  check("checkpoint label", named.label, "Keep this");
  check("checkpoint attribution", named.session, session.sid);
  await fs.addSessionParticipants(session.sid, [{ name: "Grace", pubkey: "grace" }]);
  check(
    "participants",
    (await fs.getSession(session.sid))?.participants.map((p) => p.name),
    ["Ada", "Grace"],
  );
  await fs.patchById(file.id, { body: "edit three" }, { session: session.sid });
  await fs.renameById(file.id, { name: "renamed" });
  await fs.endSession(session.sid);
  const ended = await fs.getSession(session.sid);
  check("close reason", ended?.endReason, "close");
  check("session closed", typeof ended?.endedAt, "number");
  await fs.labelVersionById(file.id, named.vid, "Retain after rename");
  const row = await fs.readVersionById(file.id, named.vid);
  check("named snapshot", row?.snapshot.body, "edit two");
  const forks: unknown = requiredFixtureValue(row, "Named version missing").snapshot.forks;
  if (forks === null || typeof forks !== "object" || !("rsrc" in forks))
    throw new Error("Named version forks missing");
  const fork = forks.rsrc;
  if (!(fork instanceof Blob)) throw new Error("Named version has no resource-fork Blob");
  check("named fork bytes", Array.from(new Uint8Array(await fork.arrayBuffer())), [0, 255, 17]);
  await fs.restoreVersionById(file.id, named.vid);
  const restored = await fs.readById(file.id);
  check("restore preserves inode", restored.id, file.id);
  check("restore preserves path", restored.path, folder + "/renamed");
  check("restore content", restored.body, "edit two");
  const retained = await Promise.all(
    (await fs.listVersionsById(file.id)).map((v) => fs.readVersionById(file.id, v.vid)),
  );
  check(
    "restore is undoable",
    retained.some((v) => v?.snapshot.body === "edit three"),
    true,
  );
  const second = await fs.beginSessionById(file.id, { app: "text" });
  await fs.removeById(file.id);
  check("remove purges sessions", await fs.listSessionsById(file.id), []);
  check("remove purges versions", await fs.listVersionsById(file.id), []);
  check("ending removed session", await fs.endSession(second.sid), null);
  await fs.remove(folder);
  return checks;
}
