export const manifest = {
  label: 'Mail',
  kind: 'app',
  category: 'internet',
  icon: 'px-mail',
  fileIcon: 'px-mail',
  description: 'Email client.',
  keywords: ['email', 'mail', 'inbox', 'messages', 'gmail', 'outlook'],
  opens:   ['mail'],
  module: () => import('./index.js'),
};
