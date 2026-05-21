// Tetris is app-only (no wallpaper twin). Claims the short URL scheme
// `tetris:` so links open the windowed app. See js/url-schemes.js.
export const appManifest = {
  label: 'Tetris',
  kind: 'app',
  category: 'game',
  icon: 'px-blocks',
  scheme: 'tetris',
  module: () => import('./app.js'),
};
