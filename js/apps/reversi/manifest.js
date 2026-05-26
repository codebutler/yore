export const manifest = {
  label: 'Reversi',
  kind: 'app',
  category: 'game',
  icon: 'px-target',
  description: 'Reversi (Othello) board game.',
  keywords: ['reversi', 'othello', 'board game', 'strategy', 'game'],
  module: () => import('./index.js'),
};
