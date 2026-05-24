export const manifest = {
  label: 'Buddies',
  kind: 'app',
  category: 'internet',
  icon: 'px-users',
  description: 'Instant messenger for chatting with peers.',
  keywords: ['chat', 'im', 'instant messenger', 'aim', 'messaging', 'friends', 'buddies', 'peers', 'talk'],
  module: () => import('./index.js'),
};
