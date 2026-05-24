export const manifest = {
  label: 'Screen Saver',
  kind: 'app',
  category: 'setting',     // lives in /System/Settings
  icon: 'px-settings-cog',
  description: 'Pick which screensavers run when idle.',
  keywords: ['screensaver', 'saver', 'settings', 'preferences', 'display', 'idle', 'lockscreen'],
  module: () => import('./index.js'),
};
