export const manifest = {
  label: 'Flick',
  kind: 'app',
  category: 'media',
  icon: 'px-video-np',          // launcher glyph
  fileIcon: 'px-clapperboard',  // movie-file glyph
  description: 'Video player.',
  keywords: ['video', 'movie', 'player', 'film', 'mp4', 'quicktime', 'vlc'],
  opens: ['movie'],
  module: () => import('./index.js'),
};
