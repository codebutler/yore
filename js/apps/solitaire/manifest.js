export const manifest = {
  label: 'Solitaire',
  kind: 'app',          // launch semantics: windowed
  category: 'game',     // listing placement: /Apps/Games
  icon: 'px-spade',
  module: () => import('./index.js'),
};
