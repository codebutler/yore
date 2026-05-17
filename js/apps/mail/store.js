import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  readById,
  writeById,
  patchById,
  removeById,
  move as vfsMove,
  mkdir as vfsMkdir,
  pathFor,
} from '../../vfs/index.js';

const ROOT = '/Home/Mail';
export const FOLDERS = ['Inbox', 'Outbox', 'Sent', 'Drafts'];

function folderPath(folder) {
  return `${ROOT}/${folder}`;
}

async function ensureFolder(folder) {
  for (const path of [ROOT, folderPath(folder)]) {
    try { await vfsMkdir(path); }
    catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') {
        const existing = await vfsStat(path).catch(() => null);
        if (!existing) throw err;
      }
    }
  }
}

export async function ensureAllFolders() {
  for (const f of FOLDERS) await ensureFolder(f);
}

function sanitizeName(s) {
  const out = String(s || '').replace(/[\/\\:*?"<>|\n\r\t]+/g, ' ').trim();
  return out || '(no subject)';
}

async function uniquePath(path) {
  const existing = await vfsStat(path).catch(() => null);
  if (!existing) return path;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${path}-${i}`;
    const hit = await vfsStat(candidate).catch(() => null);
    if (!hit) return candidate;
  }
  return path;
}

function recordFor(envelope) {
  return {
    type: 'mail',
    creator: 'mail',
    body: JSON.stringify(envelope),
  };
}

export function envelopeFromRecord(rec) {
  try { return JSON.parse(rec?.body || '{}'); }
  catch { return null; }
}

export async function listFolder(folder) {
  await ensureFolder(folder);
  const items = await vfsList(folderPath(folder)).catch(() => []);
  const out = [];
  for (const entry of items) {
    if (entry.type === 'folder') continue;
    let env = null;
    try {
      const rec = await readById(entry.id);
      env = envelopeFromRecord(rec);
    } catch { continue; }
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

export async function writeMessage(folder, envelope) {
  await ensureFolder(folder);
  const name = sanitizeName(envelope.subject);
  const path = await uniquePath(`${folderPath(folder)}/${name}`);
  const entry = await vfsWrite(path, recordFor(envelope));
  return { id: entry.id, path: entry.path };
}

export async function readEnvelope(id) {
  const rec = await readById(id);
  return envelopeFromRecord(rec);
}

export async function updateEnvelope(id, patch) {
  const env = await readEnvelope(id);
  if (!env) return null;
  const next = { ...env, ...patch };
  await writeById(id, recordFor(next));
  return next;
}

export async function moveMessage(id, toFolder) {
  await ensureFolder(toFolder);
  const srcPath = await pathFor(id);
  if (!srcPath) return null;
  const env = await readEnvelope(id);
  const name = sanitizeName(env?.subject);
  const dstPath = await uniquePath(`${folderPath(toFolder)}/${name}`);
  return vfsMove(srcPath, dstPath);
}

export async function deleteMessage(id) {
  await removeById(id);
}

export async function markRead(id, ts = Date.now()) {
  const env = await readEnvelope(id);
  if (!env || env.readAt) return env;
  return updateEnvelope(id, { readAt: ts });
}

export async function findInboxMsgIds() {
  const items = await listFolder('Inbox');
  const set = new Set();
  for (const item of items) set.add(item.envelope.msgId);
  return set;
}

export async function findOutboxEnvelopes() {
  const items = await listFolder('Outbox');
  return items;
}

export function rootPath() { return ROOT; }
