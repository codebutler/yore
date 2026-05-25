export const manifest = {
  label: 'Solitaire',
  kind: 'app',          // launch semantics: windowed
  category: 'game',     // listing placement: /Apps/Games
  icon: 'px-spade',
  description: 'Klondike solitaire card game.',
  keywords: ['solitaire', 'cards', 'klondike', 'patience', 'card game', 'game'],
  module: () => import('./index.js'),
};
