export const manifest = {
  label: 'Clock',
  kind: 'app',
  category: 'tool',
  icon: 'px-clock',
  description: 'Clock with alarms, timers, and stopwatch.',
  keywords: ['clock', 'time', 'alarm', 'timer', 'stopwatch', 'countdown', 'watch'],
  module: () => import('./index.js'),
};
