// Shared share/join dialogs for collaborative apps (Text, Paint, …).
// One slug-entry dialog implementation so the host "Share…" and peer
// "Join…" flows look and behave identically everywhere. Built on the
// OS prompt dialog (js/dialog.js) rather than per-app utility windows.
//
//   const slug = await promptShareSlug(lastSlug); // host
//   const slug = await promptJoinSlug();          // peer
//   if (!slug) return; // cancelled or empty
//
// Both resolve to a sanitized slug (lowercase, hyphenated, alphanumeric)
// or null when the user cancels / leaves it empty. The slug feeds
// straight into a Trystero room name, so anything exotic is normalized
// away here.

import { promptDialog } from '../dialog.js';

// Lowercase, hyphen-separated, alphanumerics only. Shared by every
// caller so the same input always lands in the same room.
export function sanitizeSlug(raw) {
  return String(raw || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Host flow: pick a session name others can join. Pre-fills with the
// last name typed (per-window memory lives in the app).
export async function promptShareSlug(defaultValue = '') {
  const v = await promptDialog(
    'Pick a name others can use to join. Lowercase letters, numbers, and hyphens.',
    { title: 'Share', defaultValue, placeholder: 'e.g. design-sync', okLabel: 'Share', trim: true },
  );
  if (v == null) return null;
  return sanitizeSlug(v) || null;
}

// Peer flow: enter an existing session name to join.
export async function promptJoinSlug() {
  const v = await promptDialog(
    'Enter the session name to join.',
    { title: 'Join', placeholder: 'e.g. design-sync', okLabel: 'Join', trim: true },
  );
  if (v == null) return null;
  return sanitizeSlug(v) || null;
}
