export const manifest = {
  label: 'Surf',
  kind: 'app',
  category: 'internet',
  icon: 'px-globe',          // launcher glyph
  fileIcon: 'px-file-text',  // page-file glyph
  description: 'Web browser.',
  keywords: ['browser', 'web', 'internet', 'url', 'http', 'website'],
  opens: ['webpage'],
  module: () => import('./index.js'),
};
