// Named SVG icon path data, used by file-tile and timeline-item renderers.
// Brand logos (github / linkedin / twitter) remain hand-drawn at 16×16
// because Pixelarticons doesn't ship brand glyphs. Everything else is
// Pixelarticons path data at 24×24.
//
// Entry shapes:
//   string                   — path data, 16×16 viewBox (legacy / brands)
//   { vb, path }             — path data with explicit viewBox

export const ICONS = {
  // Contact tile icons (custom brand glyphs, 16×16)
  github: `<path fill="currentColor" d="M8 1c-3.87 0-7 3.13-7 7 0 3.09 2.01 5.71 4.79 6.64.35.06.48-.15.48-.34v-1.18c-1.95.42-2.36-.94-2.36-.94-.32-.81-.78-1.03-.78-1.03-.64-.43.05-.42.05-.42.71.05 1.08.73 1.08.73.63 1.07 1.65.76 2.05.58.06-.45.25-.76.45-.94-1.55-.18-3.18-.78-3.18-3.45 0-.76.27-1.39.72-1.88-.07-.18-.31-.89.07-1.86 0 0 .59-.19 1.93.72.56-.16 1.16-.23 1.76-.24.6.01 1.2.08 1.76.24 1.34-.91 1.93-.72 1.93-.72.38.97.14 1.68.07 1.86.45.49.72 1.12.72 1.88 0 2.68-1.63 3.27-3.18 3.44.25.22.48.65.48 1.31v1.95c0 .19.13.41.49.34C12.99 13.7 15 11.09 15 8c0-3.87-3.13-7-7-7z"/>`,
  linkedin: `<path fill="currentColor" d="M3 3h2.5v2.5h-2.5zM3 6.5h2.5v6.5h-2.5zM7 6.5h2.4v.9c.34-.6 1.18-1.1 2.36-1.1 2.52 0 2.74 1.6 2.74 3.7v3h-2.5v-2.7c0-.94 0-2.15-1.31-2.15s-1.5 1.02-1.5 2.07v2.78h-2.4z"/>`,
  twitter: `<path fill="currentColor" d="M11.5 2h2L8.7 7.5 14 14h-4.5L6 9.7 2 14H.5l4.6-5.9L0 2h4.6L8 5.9 11.5 2zM10 12.8h1.1L4 3.2H2.8L10 12.8z"/>`,

  // Pixelarticons (24×24)
  email:   { vb: '0 0 24 24', path: `<path d="M6 8h2v2H6zm2 2h2v2H8zm10-2h-2v2h2zm-2 2h-2v2h2zm-6 2h4v2h-4zM2 6h2v12H2zm18 0h2v12h-2zM4 4h16v2H4zm0 14h16v2H4z"/>` },
  archive: { vb: '0 0 24 24', path: `<path d="M3 2h18v2H3zm0 5h18v2H3zM1 4h2v3H1zm20 0h2v3h-2zm-2 5h2v11h-2zM3 9h2v11H3zm2 11h14v2H5zm4-9h6v2H9z"/>` },
  back:    { vb: '0 0 24 24', path: `<path d="M20 11v2H4v-2zM8 13v2H6v-2zm2 2v2H8v-2zm2 2v2h-2v-2zm-4-6V9H6v2z"/><path d="M10 15V7H8v8zm2 2V5h-2v12z"/>` },
  doc:     { vb: '0 0 24 24', path: `<path d="M6 4H4v16h2zm10-2H6v2h10zm4 4h-2v14h2zm-2 14H6v2h12zM16 4h2v2h-2zm-4 0h2v6h-2z"/><path d="M12 8h6v2h-6zm-4 8h8v2H8zm0-4h8v2H8zm0-4h2v2H8z"/>` },
  talk:    { vb: '0 0 24 24', path: `<path d="M4 6h12v2H4zM2 8h2v6H2zm2 6h12v2H4zM20 2h2v18h-2zm-2 16h2v2h-2zm-2-2h2v2h-2zm0-12h2v2h-2zm2-2h2v2h-2zM8 8h2v6H8zm-2 8h2v4H6zm2 4h4v2H8zm2-4h2v4h-2z"/>` },
  star:    { vb: '0 0 24 24', path: `<path d="M6 3h12v2H6z"/><path d="M6 3h2v12H6zm10 0h2v12h-2z"/><path d="M16 5h6v2h-6zM2 5h6v2H2zm0 2h2v4H2zm2 4h2v2H4zm14 0h2v2h-2zm2-4h2v4h-2zM8 15h8v2H8zm3 2h2v4h-2z"/>` },
};
