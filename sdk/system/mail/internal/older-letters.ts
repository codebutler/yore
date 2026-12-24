// Letters between apps that an older Yore filed with their text in the open
// (letter-seal.ts) get it sealed. Nothing of a letter may be lost by it: the
// sealed one is written beside the mailbox, read back and opened, and only when
// it says all that the letter says does it take the letter's place, in one
// step. Whatever stops it leaves the letter whole, for the next start.
//
// No version is kept of what is sealed, which would have the text again. Those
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
  writeById,
} from "../../files.ts";
import { rewordById } from "../../files/internal/reword.ts";
import { isLocked, type StoredEnvelope } from "./mail-model.ts";
import { mailNetDebug } from "./net-debug.ts";
import { envelopeFromRecord, FOLDERS, recordFor, storedEnvelope } from "./store.ts";

/** Whether what a file has is sealed, opens, and says all that `letter` says. */
async function says(
  record: { body?: string } | null | undefined,
  letter: StoredEnvelope,
): Promise<boolean> {
  const stored = storedEnvelope(record);
  if (!stored || !isLocked(stored)) return false;
  const opened = await envelopeFromRecord(record);
  return (
    !!opened &&
    !isLocked(opened) &&
    Object.keys(letter).every((key) => JSON.stringify(opened[key]) === JSON.stringify(letter[key]))
  );
}

async function sealLetterFile(id: string, folder: string): Promise<void> {
  const file = await statById(id);
  const record = await readById(id);
  const letter = storedEnvelope(record);
  if (!file || !letter?.msgId || !letter.kind || letter.sealed !== undefined) return;
  const sealed = await recordFor(letter);
  await mkdir(folder).catch(() => {});
  const copy = await write(`${folder}/${encodeURIComponent(id)}`, { ...sealed, versioning: false });
  if (!copy.id) throw new Error("the sealed letter has no id");
  if (!(await says(await readById(copy.id), letter)))
    throw new Error("the sealed letter does not say what the letter says");
  await rewordById(id, sealed, { modifiedAt: Number(file.modifiedAt), size: file.size });
  if (!(await says(await readById(id), letter))) {
    await writeById(id, { ...sealed, body: record.body ?? JSON.stringify(letter) });
    throw new Error("the letter was not sealed as it should be, and is as it was");
  }
  await removeById(copy.id);
}

/** Seals the older letters of every folder. With no identity, or while the one
 *  in use is not the one that is kept, it leaves them all as they are. */
export async function sealOlderLetters(): Promise<void> {
  const mine = current()?.nostrPubkey;
  if (!mine || (await getIdentity())?.nostrPubkey !== mine) return;
  const mail = appDataFolder("mail");
  const beside = `${mail}/Sealing`;
  // (What an earlier start left of its copies. The letters are in their places.)
  await remove(beside).catch(() => {});
  for (const folder of FOLDERS)
    for (const { id, type } of await list(`${mail}/${folder}`).catch(() => [])) {
      if (type === "folder" || !id) continue;
      try {
        await sealLetterFile(id, beside);
      } catch (error) {
        // (Its message may name the letter's file, which is its subject.)
        const { code } = error as { code?: string };
        mailNetDebug("letter not sealed", { id, reason: code ?? "failed" });
      }
    }
  await remove(beside).catch(() => {});
}
