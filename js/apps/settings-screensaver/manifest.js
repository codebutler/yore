export const manifest = {
  label: 'Screen Saver',
  kind: 'app',
  category: 'setting',     // lives in /System/Settings
  icon: 'px-settings-cog',
  module: () => import('./index.js'),
};
