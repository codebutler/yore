import {
  list as vfsList,
  write as vfsWrite,
  patch as vfsPatch,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  readBlob,
  stat,
} from '../../vfs/index.js';
import { DEFAULT_MODEL_ID, DEFAULT_SYSTEM_PROMPT } from './models.js';

const ROOT = '/Home/Library/Butler';

/** @typedef {{ role: 'user' | 'assistant', content: string, ts: number }} ChatMessage */
/** @typedef {{ schema: 1, id: string, title: string, model: string, systemPrompt: string, messages: ChatMessage[], createdAt: number, updatedAt: number }} Chat */

async function ensureRoot() {
  for (const p of ['/Home/Library', ROOT]) {
    try { await vfsMkdir(p); } catch (e) {
      if (!/exist/i.test(String(e?.message || e))) throw e;
    }
  }
}

/** @returns {Promise<Array<{ name: string, path: string, updatedAt: number }>>} */
export async function listChats() {
  await ensureRoot();
  const entries = await vfsList(ROOT);
  return entries
    .filter(e => e.type === 'file' && e.name.endsWith('.json'))
    .map(e => ({
      name: e.name.replace(/\.json$/, ''),
      path: `${ROOT}/${e.name}`,
      updatedAt: e.modifiedAt ?? 0,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** @returns {Promise<Chat>} */
export async function loadChat(path) {
  const blob = await readBlob(path);
  const text = await blob.text();
  return JSON.parse(text);
}

/** @param {Chat} chat */
export async function saveChat(path, chat) {
  await ensureRoot();
  chat.updatedAt = Date.now();
  const blob = new Blob([JSON.stringify(chat)], { type: 'application/json' });
  try {
    await stat(path);
    await vfsPatch(path, { blob, size: blob.size, mime: 'application/json' });
    return;
  } catch (e) { /* ENOENT — fall through */ }
  await vfsWrite(path, {
    type: 'file',
    mime: 'application/json',
    size: blob.size,
    blob,
  });
}

/** @returns {Promise<{ path: string, chat: Chat }>} */
export async function createChat({ model = DEFAULT_MODEL_ID, systemPrompt = DEFAULT_SYSTEM_PROMPT } = {}) {
  await ensureRoot();
  const id = crypto.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const chat = {
    schema: 1,
    id,
    title: 'New Chat',
    model,
    systemPrompt,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  const path = await uniqueChatPath('New Chat');
  await saveChat(path, chat);
  return { path, chat };
}

export async function renameChat(oldPath, newTitle) {
  const newPath = await uniqueChatPath(newTitle, oldPath);
  if (newPath === oldPath) return oldPath;
  const chat = await loadChat(oldPath);
  chat.title = newTitle;
  await saveChat(newPath, chat);
  await vfsRemove(oldPath);
  return newPath;
}

export async function removeChat(path) {
  await vfsRemove(path);
}

export function displayTitle(chat) {
  if (chat.title && chat.title !== 'New Chat') return chat.title;
  const firstUser = chat.messages.find(m => m.role === 'user');
  if (firstUser) return firstUser.content.slice(0, 40).trim() || 'New Chat';
  return 'New Chat';
}

async function uniqueChatPath(title, excludePath = null) {
  const base = title.replace(/[\/\\:*?"<>|]+/g, '_').trim() || 'New Chat';
  const existing = new Set((await vfsList(ROOT))
    .filter(e => e.type === 'file' && e.name.endsWith('.json'))
    .map(e => `${ROOT}/${e.name}`));
  if (excludePath) existing.delete(excludePath);
  let candidate = `${ROOT}/${base}.json`;
  let n = 2;
  while (existing.has(candidate)) {
    candidate = `${ROOT}/${base} ${n}.json`;
    n++;
  }
  return candidate;
}
