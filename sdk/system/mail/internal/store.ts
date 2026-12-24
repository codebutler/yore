import { letterForFile, letterFromFile } from "./letter-seal.ts";
import { inboxLetterKey, isLocked, type StoredEnvelope } from "./mail-model.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  readById,
  writeById,
  removeById,
  move as vfsMove,
  mkdir as vfsMkdir,
  appFolderIcon,
  appDataFolder,
  pathFor,
} from "../../files.ts";

// The mailbox lives in mail's data folder; asked at call time (the
// filesystem binds after this module loads).
function mailRoot(): string {
  return appDataFolder("mail");
}
const ROOT_ICON = appFolderIcon("px-mail");
export const FOLDERS = ["Inbox", "Outbox", "Sent", "Drafts"];

function folderPath(folder: string) {
  return `${mailRoot()}/${folder}`;
}

async function ensureFolder(folder: string) {
  const entries: [string, { icon?: typeof ROOT_ICON } | undefined][] = [
    [mailRoot(), { icon: ROOT_ICON }],
    [folderPath(folder), undefined],
  ];
  for (const [path, opts] of entries) {
    try {
      await vfsMkdir(path, opts);
    } catch (err) {
      const code = (err as { code?: string } | null | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") {
        const existing = await vfsStat(path).catch(() => null);
        if (!existing) throw err;
      }
    }
  }
}

export async function ensureAllFolders() {
  for (const f of FOLDERS) await ensureFolder(f);
}

function sanitizeName(s: unknown) {
  // Stored legacy subjects retain native coercion, including conversion failures.
  // oxlint-disable-next-line typescript/no-base-to-string
  const out = String(s || "")
    .replace(/[/\\:*?"<>|\n\r\t]+/g, " ")
    .trim();
  return out || "(no subject)";
}

/** Where the letter `id` is; null when that is no letter in mail's own folders.
 *  A program gives the id, and every file has one. */
export async function letterPath(id: string): Promise<string | null> {
  const path = await pathFor(id);
  const isLetter = FOLDERS.some(
    (folder) => path?.slice(0, path.lastIndexOf("/")) === folderPath(folder),
  );
  return isLetter ? path : null;
}

async function uniquePath(path: string) {
  const existing = await vfsStat(path).catch(() => null);
  if (!existing) return path;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${path}-${String(i)}`;
    const hit = await vfsStat(candidate).catch(() => null);
    if (!hit) return candidate;
  }
  return path;
}

export async function recordFor(envelope: StoredEnvelope) {
  return {
    type: "mail",
    creator: "mail",
    body: JSON.stringify(await letterForFile(envelope)),
  };
}

/** What a letter's file says, as it stands there. */
export function storedEnvelope(rec: { body?: string } | null | undefined): StoredEnvelope | null {
  try {
    return JSON.parse(rec?.body || "{}") as StoredEnvelope;
  } catch {
    return null;
  }
}

/** The letter in a file, opened where it is sealed. */
export async function envelopeFromRecord(
  rec: { body?: string } | null | undefined,
): Promise<StoredEnvelope | null> {
  const stored = storedEnvelope(rec);
  return stored && letterFromFile(stored);
}

export async function listFolder(folder: string) {
  await ensureFolder(folder);
  const items = await vfsList(folderPath(folder)).catch(() => []);
  const out = [];
  for (const entry of items) {
    if (entry.type === "folder" || entry.id == null) continue;
    let env = null;
    try {
      const rec = await readById(entry.id);
      env = await envelopeFromRecord(rec);
    } catch {
      continue;
    }
    if (!env || !env.msgId) continue;
    out.push({
      id: entry.id,
      path: entry.path,
      name: entry.name,
      envelope: env,
    });
  }
  out.sort((a, b) => (b.envelope.sentAt || 0) - (a.envelope.sentAt || 0));
  return out;
}

export async function writeMessage(folder: string, envelope: StoredEnvelope) {
  await ensureFolder(folder);
  const name = sanitizeName(envelope.subject);
  const path = await uniquePath(`${folderPath(folder)}/${name}`);
  const entry = await vfsWrite(path, await recordFor(envelope));
  const id = entry.id;
  if (id == null) throw new Error("Mail write returned no inode id");
  return { id, path: entry.path };
}

export async function readEnvelope(id: string) {
  if (!(await letterPath(id))) throw new Error(`ENOENT: no letter ${id}`);
  const rec = await readById(id);
  return envelopeFromRecord(rec);
}

/** Null, and the file as it was, when there is no letter to change: one that
 *  cannot be opened would lose what is sealed in it. */
export async function updateEnvelope(id: string, patch: StoredEnvelope) {
  const env = await readEnvelope(id);
  if (!env || isLocked(env)) return null;
  const next = { ...env, ...patch };
  await writeById(id, await recordFor(next));
  return next;
}

export async function moveMessage(id: string, toFolder: string) {
  await ensureFolder(toFolder);
  const srcPath = await letterPath(id);
  if (!srcPath) return null;
  const env = await readEnvelope(id);
  const name = sanitizeName(env?.subject);
  const dstPath = await uniquePath(`${folderPath(toFolder)}/${name}`);
  return vfsMove(srcPath, dstPath);
}

export async function deleteMessage(id: string) {
  if (await letterPath(id)) await removeById(id);
}

export async function markRead(id: string, ts = Date.now()) {
  const env = await readEnvelope(id);
  if (!env || env.readAt || isLocked(env)) return env;
  return updateEnvelope(id, { readAt: ts });
}

export async function findInboxLetters(): Promise<Map<string, StoredEnvelope>> {
  const items = await listFolder("Inbox");
  const found = new Map<string, StoredEnvelope>();
  for (const item of items) {
    // (Whether one that cannot be opened is the same letter as one that comes
    // now, nobody can say: that one is filed too.)
    if (isLocked(item.envelope)) continue;
    const { from, msgId } = item.envelope;
    if (typeof from === "string" && typeof msgId === "string")
      found.set(inboxLetterKey(from, msgId), item.envelope);
  }
  return found;
}

// Seed a welcome message in the Inbox on first launch. Guarded by a
// localStorage flag so deleting the message doesn't resurrect it. The
// envelope has no real `from` pubkey — fromName "Yore" carries the
// display label, and the preview pane's "click to add to contacts"
// affordance is suppressed because env.from is null.
const SEED_FLAG_KEY = "mail.seeded";

export async function seedDefaultsIfNeeded(
  identity:
    | {
        pubkey: string;
        screenName: string | null;
      }
    | null
    | undefined,
) {
  try {
    if (readLocalStorage(SEED_FLAG_KEY)) return;
  } catch {
    return;
  }
  try {
    writeLocalStorage(SEED_FLAG_KEY, String(Date.now()));
  } catch {}
  const envelope: StoredEnvelope = {
    msgId: "yore-welcome-" + String(Date.now()),
    from: undefined,
    fromName: "Yore",
    to: identity?.pubkey || undefined,
    toName: identity?.screenName || "",
    subject: "Welcome to Yore Mail",
    sentAt: Date.now() - 60_000,
    readAt: undefined,
    body: [
      "Hello, and welcome to Yore.",
      "",
      "This is YorePost — mail over YoreNet, peer to peer. No servers, no accounts.",
      "Your address is the long key shown in the status bar below.",
      "Share it with friends and they can write to you directly.",
      "",
      "Some things to try:",
      "  · Click the compose button to write someone a message",
      "  · Drag the dividers between panes to resize them",
      "  · Click a column header to sort the message list",
      "  · Right-click your address to copy it",
      "",
      `Your messages live in ${mailRoot()}/ in the file system.`,
      "You can drag them around in Filer just like any other file.",
      "",
      "— Yore",
    ].join("\n"),
  };
  try {
    await writeMessage("Inbox", envelope);
  } catch (e) {
    console.error("[mail] seed default failed:", e);
  }
}

/** The letters to deliver. One that cannot be opened waits in the Outbox: it
 *  would go out empty. */
export async function findOutboxEnvelopes() {
  return (await listFolder("Outbox")).filter((item) => !isLocked(item.envelope));
}
