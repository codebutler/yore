// Letters between apps that lie in mail's folders otherwise than they are to
// (letter-seal.ts) are written anew: an older Yore filed them with their text in
// the open, and mail's folder may be synced, or no more, since they were filed.
// Nothing of a letter may be lost by it: the new form is written beside the
// mailbox, read back and opened, and only when it says all that the letter says
// does it take the letter's place, in one step. The copy beside it goes only when
// the letter in its place was read and is whole.
//
// No version is kept of what is replaced, which would have the text again. Those
// there are stay, and so do letters in the Trash.

import { getIdentity } from "../../identity/internal/identity-storage.ts";
import { current } from "../../identity/internal/keys.ts";
import {
  appDataFolder,
  list,
  mkdir,
  readById,
  remove,
  removeById,
  statById,
  write,
  type FileEntry,
} from "../../files.ts";
import { rewordById } from "../../files/internal/reword.ts";
import { isMailSynced } from "./letter-seal.ts";
import { isForApps, isLocked, type StoredEnvelope } from "./mail-model.ts";
import { mailNetDebug } from "./net-debug.ts";
import { envelopeFromRecord, FOLDERS, recordFor, storedEnvelope } from "./store.ts";

type Stored = { body?: string } | null | undefined;

/** The letter that a file has, whole; null for one that is torn, or is sealed
 *  and does not open. */
async function wholeLetter(record: Stored): Promise<StoredEnvelope | null> {
  const letter = await envelopeFromRecord(record);
  return letter?.msgId && !isLocked(letter) ? letter : null;
}

/** Whether a file is as `isSealed` says, and has all that `letter` says. */
async function says(record: Stored, letter: StoredEnvelope, isSealed: boolean): Promise<boolean> {
  const stored = storedEnvelope(record);
  const found = await wholeLetter(record);
  return (
    !!stored &&
    !!found &&
    isLocked(stored) === isSealed &&
    Object.keys(letter).every(
      (key) => key === "sealed" || JSON.stringify(found[key]) === JSON.stringify(letter[key]),
    )
  );
}

const asRead = (file: Pick<FileEntry, "modifiedAt" | "size" | "generation">) => ({
  modifiedAt: Number(file.modifiedAt),
  size: file.size,
  generation: file.generation,
});

/** Removes the copy of the letter `id` when the letter itself is whole where it
 *  belongs, or was deleted. One that is not gets back what the copy says; while
 *  that fails the copy stays. */
async function letGo(id: string, copy: string): Promise<void> {
  const file = await statById(id);
  if (file && !(await wholeLetter(await readById(id)))) {
    const saved = await readById(copy);
    const letter = await wholeLetter(saved);
    // (Neither opens: the identity that they are sealed for is away.)
    if (!letter) return;
    await rewordById(id, { type: "mail", creator: "mail", body: saved.body ?? "" }, asRead(file));
    if (!(await wholeLetter(await readById(id)))) return;
  }
  await removeById(copy);
}

async function writeAnew(id: string, folder: string): Promise<void> {
  const file = await statById(id);
  const record = await readById(id);
  const letter = await wholeLetter(record);
  if (!file || !letter || !isForApps(letter)) return;
  const next = await recordFor(letter);
  const isSealed = isLocked(storedEnvelope(next) ?? {});
  if (isLocked(storedEnvelope(record) ?? {}) === isSealed) return;
  await mkdir(folder).catch(() => {});
  const copy = await write(`${folder}/${encodeURIComponent(id)}`, { ...next, versioning: false });
  if (!copy.id) throw new Error("the copy of a letter has no id");
  try {
    if (!(await says(await readById(copy.id), letter, isSealed)))
      throw new Error("the copy of a letter does not say what the letter says");
    const written = await rewordById(id, next, asRead(file));
    if (!(await says(await readById(id), letter, isSealed)))
      // Refused where somebody wrote it since: theirs is the newer one.
      await rewordById(
        id,
        { ...next, body: record.body ?? JSON.stringify(letter) },
        asRead(written),
      );
  } finally {
    await letGo(id, copy.id);
  }
}

/** Another program may be at the same: its copies are not looked at yet. */
const LEFT_AFTER_MS = 60_000;

/** What an earlier start left beside the mailbox. */
async function letGoOfLeft(beside: string): Promise<void> {
  for (const { id, name, modifiedAt } of await list(beside).catch(() => [])) {
    if (!id || !name || Date.now() - Number(modifiedAt) < LEFT_AFTER_MS) continue;
    try {
      await letGo(decodeURIComponent(name), id);
    } catch (error) {
      noted(id, error);
    }
  }
}

function noted(id: string, error: unknown): void {
  // (Its message may name the letter's file, which is its subject.)
  const { code } = error as { code?: string };
  mailNetDebug("letter not written anew", { id, reason: code ?? "failed" });
}

/** Writes the letters of every folder as they are to lie there. With no identity,
 *  while the one in use is not the one that is kept, or while nobody can say
 *  whether mail's folder is synced, it leaves them all as they are. */
export async function settleLetters(): Promise<void> {
  const mine = current()?.nostrPubkey;
  if (!mine || (await getIdentity())?.nostrPubkey !== mine) return;
  await isMailSynced();
  const mail = appDataFolder("mail");
  const beside = `${mail}/Sealing`;
  await letGoOfLeft(beside);
  for (const folder of FOLDERS)
    for (const { id, type } of await list(`${mail}/${folder}`).catch(() => [])) {
      if (type === "folder" || !id) continue;
      try {
        await writeAnew(id, beside);
      } catch (error) {
        noted(id, error);
      }
    }
  const left = await list(beside).catch(() => null);
  if (left?.length === 0) await remove(beside).catch(() => {});
}
