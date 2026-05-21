export const manifest = {
  label: 'Cards',
  kind: 'app',
  category: 'tool',
  icon: 'px-contact',
  opens:   ['card'],
  module: () => import('./index.js'),
};
