// Pure data helpers for a Slide stack. No DOM, no async, no VFS.

const DEFAULT_W = 640;
const DEFAULT_H = 400;
const rand = () => Math.random().toString(36).slice(2, 10);

export function newCard() {
  return { id: 'card-' + rand(), paint: '', objects: [] };
}

export function newStack() {
  return { version: 1, width: DEFAULT_W, height: DEFAULT_H, current: 0, cards: [newCard()] };
}

export function parseStack(body) {
  let raw;
  try { raw = typeof body === 'string' ? JSON.parse(body) : body; }
  catch { raw = null; }
  if (!raw || typeof raw !== 'object') return newStack();
  const cards = Array.isArray(raw.cards) && raw.cards.length
    ? raw.cards.map(normalizeCard) : [newCard()];
  return {
    version: 1,
    width:   Number.isFinite(raw.width)  ? raw.width  : DEFAULT_W,
    height:  Number.isFinite(raw.height) ? raw.height : DEFAULT_H,
    current: clamp(raw.current ?? 0, 0, cards.length - 1),
    cards,
  };
}

function normalizeCard(c) {
  return {
    id:    typeof c?.id === 'string'    ? c.id    : 'card-' + rand(),
    paint: typeof c?.paint === 'string' ? c.paint : '',
    objects: Array.isArray(c?.objects) ? c.objects.filter(isValidObject) : [],
  };
}

function isValidObject(o) {
  return o && typeof o === 'object'
    && (o.kind === 'text' || o.kind === 'button' || o.kind === 'image')
    && Number.isFinite(o.x) && Number.isFinite(o.y)
    && Number.isFinite(o.w) && Number.isFinite(o.h);
}

export function serializeStack(stack) { return JSON.stringify(stack); }

export function newObject(kind, props = {}) {
  const base = { id: 'obj-' + rand(), kind, x: 0, y: 0, w: 100, h: 30 };
  if (kind === 'text')   return { ...base, content: '', ...props };
  if (kind === 'button') return { ...base, label: 'Button', link: { kind: 'rel', dir: 'next' }, ...props };
  if (kind === 'image')  return { ...base, src: '', ...props };
  throw new Error('unknown object kind: ' + kind);
}

export function addCardAfter(stack, index) {
  const card = newCard();
  stack.cards.splice(index + 1, 0, card);
  stack.current = index + 1;
  return card;
}

export function deleteCard(stack, index) {
  if (stack.cards.length <= 1) return false;
  stack.cards.splice(index, 1);
  stack.current = Math.min(stack.current, stack.cards.length - 1);
  return true;
}

export function duplicateCard(stack, index) {
  const src = stack.cards[index];
  const clone = {
    id: 'card-' + rand(),
    paint: src.paint,
    objects: src.objects.map(o => ({ ...o, id: 'obj-' + rand() })),
  };
  stack.cards.splice(index + 1, 0, clone);
  stack.current = index + 1;
  return clone;
}

function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}
