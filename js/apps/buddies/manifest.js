export const manifest = {
  label: 'Buzz',
  kind: 'app',
  category: 'internet',
  icon: 'px-pager',
  description: 'Instant messenger for chatting with peers.',
  keywords: ['chat', 'im', 'instant messenger', 'aim', 'messaging', 'friends', 'buddies', 'buzz', 'pager', 'peers', 'talk'],
  module: () => import('./index.js'),
};
