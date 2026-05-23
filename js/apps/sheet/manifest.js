export const manifest = {
  label: 'Sheet',
  kind: 'app',
  category: 'work',
  icon: 'px-grid-2x2',
  fileIcon: 'px-grid-2x2',
  opens:   ['sheet'],
  creates: [{
    label: 'Sheet',
    type:  'sheet',
    defaultName:   'New Sheet',
    defaultRecord: {
      type: 'sheet',
      creator: 'sheet',
      body: '{"version":1,"cells":{},"cols":{},"rows":{},"images":[]}',
    },
  }],
  module: () => import('./index.js'),
};
