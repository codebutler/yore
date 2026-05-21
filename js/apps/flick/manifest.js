export const manifest = {
  label: 'Flick',
  kind: 'app',
  category: 'media',
  icon: 'px-video-np',          // launcher glyph
  fileIcon: 'px-clapperboard',  // movie-file glyph
  opens: ['movie'],
  module: () => import('./index.js'),
};
