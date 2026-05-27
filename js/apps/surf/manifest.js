export const manifest = {
  label: 'Surf',
  kind: 'app',
  category: 'internet',
  icon: 'px-globe',          // launcher glyph
  fileIcon: 'px-file-text',  // page-file glyph
  description: 'Browse the in-world web.',
  keywords: ['browser', 'web', 'internet', 'url', 'website', 'surf'],
  opens: ['webpage'],
  module: () => import('./index.js'),
};
