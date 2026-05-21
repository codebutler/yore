export const manifest = {
  label: 'Stickies',
  kind: 'app',
  category: 'tool',
  icon: 'px-note',
  eager: true,                 // mount() migrates legacy /Documents/Notes/ → /Documents/Stickies/
  opens:   ['note'],
  creates: [{
    label: 'Sticky',
    type:  'note',
    defaultName: 'Sticky 1',
    // Custom create() handler — lands the sticky in
    // /Home/Documents/Stickies/ no matter where the menu fired,
    // and opens it immediately on the desktop layer.
    create: async (parentPath, extras) => {
      const mod = await import('./index.js');
      return mod.createSticky(parentPath, extras);
    },
  }],
  module: () => import('./index.js'),
};
