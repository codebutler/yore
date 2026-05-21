export const manifest = {
  label: 'Surf',
  kind: 'app',
  category: 'internet',
  icon: 'px-globe',          // launcher glyph
  fileIcon: 'px-file-text',  // page-file glyph
  opens: ['page'],
  module: () => import('./index.js'),
};
