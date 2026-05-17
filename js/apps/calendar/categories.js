// Fixed event-category palette. Each category has a stable key (stored
// on the event record), a label (shown in the editor + sidebar), and a
// color expressed as both a CSS variable hook and a fallback hex so
// rendering works before any theme stylesheet binds.
//
// Keys are stable and persisted in event records — don't rename.

export const CATEGORIES = [
  { key: 'work',     label: 'Work',     color: '#3a7dff' },
  { key: 'personal', label: 'Personal', color: '#2ca85f' },
  { key: 'birthday', label: 'Birthday', color: '#e26ab5' },
  { key: 'holiday',  label: 'Holiday',  color: '#c93a3a' },
  { key: 'travel',   label: 'Travel',   color: '#9a5cd1' },
  { key: 'other',    label: 'Other',    color: '#6a7a85' },
];

const BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c]));

export function categoryFor(key) {
  return BY_KEY.get(key) || BY_KEY.get('other');
}

export function categoryColor(key) {
  return categoryFor(key).color;
}
