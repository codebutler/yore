// Named SVG icon registry used by file-tile and timeline-item renderers.
// See js/components/cb-icon.js for the renderer + entry shapes.
//
// Source preference (matches css/icons.css convention): Pixelarticons
// first, HackerNoon when Pixelarticons doesn't have what we need. Brand
// glyphs (github / linkedin / twitter / etc.) are HackerNoon because
// Pixelarticons doesn't ship brand logos at all.

export const ICONS = {
  // Brand contact glyphs — HackerNoon Pixel Icon Library (brands/)
  github:   { mask: 'px-github' },
  linkedin: { mask: 'px-linkedin' },
  twitter:  { mask: 'px-twitter' },

  // Pixelarticons (24×24)
  email:   { vb: '0 0 24 24', path: `<path d="M6 8h2v2H6zm2 2h2v2H8zm10-2h-2v2h2zm-2 2h-2v2h2zm-6 2h4v2h-4zM2 6h2v12H2zm18 0h2v12h-2zM4 4h16v2H4zm0 14h16v2H4z"/>` },
  archive: { vb: '0 0 24 24', path: `<path d="M3 2h18v2H3zm0 5h18v2H3zM1 4h2v3H1zm20 0h2v3h-2zm-2 5h2v11h-2zM3 9h2v11H3zm2 11h14v2H5zm4-9h6v2H9z"/>` },
  back:    { vb: '0 0 24 24', path: `<path d="M20 11v2H4v-2zM8 13v2H6v-2zm2 2v2H8v-2zm2 2v2h-2v-2zm-4-6V9H6v2z"/><path d="M10 15V7H8v8zm2 2V5h-2v12z"/>` },
  doc:     { vb: '0 0 24 24', path: `<path d="M6 4H4v16h2zm10-2H6v2h10zm4 4h-2v14h2zm-2 14H6v2h12zM16 4h2v2h-2zm-4 0h2v6h-2z"/><path d="M12 8h6v2h-6zm-4 8h8v2H8zm0-4h8v2H8zm0-4h2v2H8z"/>` },
  talk:    { vb: '0 0 24 24', path: `<path d="M4 6h12v2H4zM2 8h2v6H2zm2 6h12v2H4zM20 2h2v18h-2zm-2 16h2v2h-2zm-2-2h2v2h-2zm0-12h2v2h-2zm2-2h2v2h-2zM8 8h2v6H8zm-2 8h2v4H6zm2 4h4v2H8zm2-4h2v4h-2z"/>` },

  // Forbes 30 Under 30 award — HackerNoon (Pixelarticons has no star)
  star: { mask: 'px-star-solid' },
};
