export const manifest = {
  label: 'Mail',
  kind: 'app',
  category: 'internet',
  icon: 'px-mail',
  fileIcon: 'px-mail',
  opens:   ['mail'],
  module: () => import('./index.js'),
};
