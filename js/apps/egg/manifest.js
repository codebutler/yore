// Lazy: window + tray icon are created on first launch. The pet sim
// only ticks while the app is loaded; it no longer runs from boot.
export const manifest = {
  label: 'Egg',
  kind: 'app',
  category: 'game',
  icon: 'px-egg',
  module: () => import('./index.js'),
};
