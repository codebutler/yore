// Combined Task Manager + Bus Monitor + Registry Editor. Three tabs:
// Processes (Quit / Kill), Bus (event log + property browser),
// Registry (localStorage editor).
export const manifest = {
  label: 'Internals',
  kind: 'app',
  category: 'tool',
  icon: 'px-cpu',
  module: () => import('./index.js'),
};
