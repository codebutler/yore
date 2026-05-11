// Named SVG icon path data, used by file-tile and timeline-item renderers.
// Each entry is the contents of an <svg viewBox="0 0 16 16">. Some are
// outline-only (stroke), others filled (fill).

export const ICONS = {
  // Contact tile icons
  github: `<path fill="currentColor" d="M8 1c-3.87 0-7 3.13-7 7 0 3.09 2.01 5.71 4.79 6.64.35.06.48-.15.48-.34v-1.18c-1.95.42-2.36-.94-2.36-.94-.32-.81-.78-1.03-.78-1.03-.64-.43.05-.42.05-.42.71.05 1.08.73 1.08.73.63 1.07 1.65.76 2.05.58.06-.45.25-.76.45-.94-1.55-.18-3.18-.78-3.18-3.45 0-.76.27-1.39.72-1.88-.07-.18-.31-.89.07-1.86 0 0 .59-.19 1.93.72.56-.16 1.16-.23 1.76-.24.6.01 1.2.08 1.76.24 1.34-.91 1.93-.72 1.93-.72.38.97.14 1.68.07 1.86.45.49.72 1.12.72 1.88 0 2.68-1.63 3.27-3.18 3.44.25.22.48.65.48 1.31v1.95c0 .19.13.41.49.34C12.99 13.7 15 11.09 15 8c0-3.87-3.13-7-7-7z"/>`,
  linkedin: `<path fill="currentColor" d="M3 3h2.5v2.5h-2.5zM3 6.5h2.5v6.5h-2.5zM7 6.5h2.4v.9c.34-.6 1.18-1.1 2.36-1.1 2.52 0 2.74 1.6 2.74 3.7v3h-2.5v-2.7c0-.94 0-2.15-1.31-2.15s-1.5 1.02-1.5 2.07v2.78h-2.4z"/>`,
  email: `<path fill="none" stroke="currentColor" stroke-width="1" d="M2 4h12v8H2z"/><path fill="none" stroke="currentColor" stroke-width="1" d="M2 4l6 4 6-4"/>`,
  twitter: `<path fill="currentColor" d="M11.5 2h2L8.7 7.5 14 14h-4.5L6 9.7 2 14H.5l4.6-5.9L0 2h4.6L8 5.9 11.5 2zM10 12.8h1.1L4 3.2H2.8L10 12.8z"/>`,
  // Action / navigation icons
  archive: `<path fill="none" stroke="currentColor" stroke-width="1" d="M2 4h4l1 1h7v8H2zM2 7h12"/>`,
  back: `<path fill="none" stroke="currentColor" stroke-width="1" stroke-linejoin="miter" d="M2 8 L8 3 L8 6 L13 6 L13 10 L8 10 L8 13 Z"/>`,
  // Timeline item icons by entry type
  doc: `<path fill="none" stroke="currentColor" stroke-width="1" d="M2 3h9l3 3v7H2zM11 3v3h3"/>`,
  talk: `<path fill="none" stroke="currentColor" stroke-width="1" d="M6 2h4a2 2 0 0 1 2 2v5a4 4 0 0 1-8 0V4a2 2 0 0 1 2-2zM8 11v3M5 14h6"/>`,
  star: `<path fill="none" stroke="currentColor" stroke-width="1" d="M8 2 L9.5 6 L14 6.3 L10.5 9 L11.5 13 L8 11 L4.5 13 L5.5 9 L2 6.3 L6.5 6 Z"/>`,
};

