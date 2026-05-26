export const manifest = {
  label: 'Calc',
  kind: 'app',
  category: 'tool',
  icon: 'px-calculator',
  description: 'Calculator.',
  keywords: ['calculator', 'math', 'arithmetic', 'compute', 'numbers', 'add', 'subtract'],
  module: () => import('./index.js'),
};
