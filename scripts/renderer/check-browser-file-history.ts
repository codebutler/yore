import { userFS } from "../../sdk/system/files/internal/user-fs.ts";
import { checkSharedFileHistory } from "../native/shared-filesystem-history-check.ts";

/** Run in a real, SW-controlled browser via the repository agent-browser workflow. */
export async function checkBrowserFileHistory() {
  const checks = await checkSharedFileHistory(userFS);
  const path = `/rollback-${crypto.randomUUID()}`;
  const file = await userFS.write(path, { type: "file", body: "committed" });
  const session = await userFS.beginSessionById(file.id, { app: "rollback-check" });
  const versions = await userFS.listVersionsById(file.id);
  const before = await userFS.getSession(session.sid);
  // Preserve each real store receiver with original.call(this), then restore in finally.
  // oxlint-disable-next-line typescript/unbound-method
  const original = IDBObjectStore.prototype.put;
  const failure = undefined;
  let rejected = false;
  try {
    IDBObjectStore.prototype.put = function (value: unknown, ...rest) {
      if (
        this.name === "files" &&
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        value.id === file.id
      ) {
        // The rollback oracle deliberately verifies rejection identity for throw undefined.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      }
      return original.call(this, value, ...rest);
    };
    try {
      await userFS.patchById(
        file.id,
        { body: "must roll back" },
        { session: session.sid, force: true },
      );
    } catch (error) {
      if (error !== failure) throw new Error("Failure identity changed", { cause: error });
      rejected = true;
    }
  } finally {
    IDBObjectStore.prototype.put = original;
  }
  if (!rejected || (await userFS.readById(file.id)).body !== "committed")
    throw new Error("File write was not rolled back");
  if (JSON.stringify(await userFS.listVersionsById(file.id)) !== JSON.stringify(versions))
    throw new Error("Version write was not rolled back");
  if (JSON.stringify(await userFS.getSession(session.sid)) !== JSON.stringify(before))
    throw new Error("Session write was not rolled back");
  await userFS.removeById(file.id);
  return [...checks, "atomic file/version/session rollback preserves throw undefined"];
}
