// @-mention parsing and rendering for chat-room messages.
//
// A "mention" is a literal `@name` in message text, where `name` is one
// or more word characters (A-Za-z0-9_). Names with spaces or punctuation
// are still allowed as screen names — they just can't be the target of
// an @mention in this v1. Mentions must be preceded by start-of-string
// or a non-word character (so "email@addr.com" doesn't get treated as a
// mention of "addr").
//
// Matching is case-insensitive. The pubkey is irrelevant for v1; we
// match on the recipient's current screen name. If someone renames,
// older messages still highlight against their old name — acceptable
// for now (the alternative would be embedding a mentions[] array of
// pubkeys in the wire envelope, which we may add later).

// Matches `@name` at a word boundary. Lookbehind keeps the boundary
// out of the capture so .index points at `@` directly.
export const MENTION_RE = /(?<=^|[^A-Za-z0-9_])@([A-Za-z0-9_]+)/g;

// Iterate all mention occurrences in `text`. Yields { index, length, name }
// where `name` is the matched screen name (without the leading `@`).
export function* iterMentions(text) {
  if (!text) return;
  MENTION_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_RE.exec(text)) !== null) {
    yield { index: m.index, length: m[0].length, name: m[1] };
  }
}

// True if `text` contains a mention of `screenName` (case-insensitive,
// whole-token match against the `\w+` mention grammar above).
export function containsMentionOf(text, screenName) {
  if (!text || !screenName) return false;
  const target = screenName.toLowerCase();
  for (const m of iterMentions(text)) {
    if (m.name.toLowerCase() === target) return true;
  }
  return false;
}

// Render `text` into a DocumentFragment, wrapping each mention in a
// styled inline <span>. Mentions that match `selfScreenName` pick up
// the highlighted-recipient look so the user sees their own callouts
// distinctly.
//
// Styling is written inline (no per-window emotion access here — this
// is a leaf module called from chat-room-view's imperative log
// builder; the mention chip's inline-set styles bypass the shadow
// boundary the same way the surrounding row's styles do).
//
// `inner` is an optional function (substring) => Node that turns the
// non-mention runs of text into nodes — used by chat-room-view to also
// smiley-ize the surrounding text. If omitted, plain text nodes are
// used.
export function renderMentions(text, { selfScreenName = null, inner = null } = {}) {
  const frag = document.createDocumentFragment();
  if (!text) return frag;
  const me = selfScreenName ? selfScreenName.toLowerCase() : null;
  let cursor = 0;
  for (const m of iterMentions(text)) {
    if (m.index > cursor) {
      const before = text.slice(cursor, m.index);
      frag.appendChild(inner ? inner(before) : document.createTextNode(before));
    }
    const span = document.createElement("span");
    span.style.fontWeight = "600";
    span.style.color = "rgb(var(--c-accent) / 0.95)";
    if (me && m.name.toLowerCase() === me) {
      span.style.background = "rgb(var(--c-accent) / 0.18)";
      span.style.color = "rgb(var(--c-fg) / 1)";
      span.style.padding = "0 3px";
      span.style.borderRadius = "2px";
    }
    span.textContent = "@" + m.name;
    frag.appendChild(span);
    cursor = m.index + m.length;
  }
  if (cursor < text.length) {
    const rest = text.slice(cursor);
    frag.appendChild(inner ? inner(rest) : document.createTextNode(rest));
  }
  return frag;
}

// Detect whether the caret in `textarea` is currently inside an
// in-progress @mention (i.e. the user has just typed `@` and is typing
// the screen name). Returns { start, query } where `start` is the index
// of the `@` and `query` is the text typed after it (possibly empty),
// or null if not in mention context.
//
// "In context" = there's an `@` somewhere before the caret, with only
// word characters between it and the caret, and the character before
// the `@` is start-of-string or a non-word character. Typing a space
// or punctuation after the name immediately exits context.
export function getMentionContext(textarea) {
  if (!textarea) return null;
  const value = textarea.value || "";
  const caret = textarea.selectionStart ?? value.length;
  let i = caret;
  while (i > 0) {
    const ch = value[i - 1];
    if (ch === "@") {
      if (i - 1 > 0) {
        const prev = value[i - 2];
        if (/[A-Za-z0-9_]/.test(prev)) return null;
      }
      return { start: i - 1, query: value.slice(i, caret) };
    }
    if (!/[A-Za-z0-9_]/.test(ch)) return null;
    i--;
  }
  return null;
}

// Replace the in-progress `@query` in `textarea` with `@<name> ` and
// move the caret to just after the trailing space. Used by the
// autocomplete popup when the user picks a member.
export function commitMention(textarea, mentionStart, name) {
  if (!textarea) return;
  const value = textarea.value || "";
  const caret = textarea.selectionStart ?? value.length;
  const insert = "@" + name + " ";
  textarea.value = value.slice(0, mentionStart) + insert + value.slice(caret);
  const next = mentionStart + insert.length;
  textarea.setSelectionRange(next, next);
  textarea.focus();
}
