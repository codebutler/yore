export const manifest = {
  label: 'Cards',
  kind: 'app',
  category: 'tool',
  icon: 'px-contact',
  description: 'Address book of contact cards.',
  keywords: ['contacts', 'address book', 'cards', 'people', 'rolodex', 'phonebook', 'addresses'],
  opens:   ['card'],
  module: () => import('./index.js'),
};
