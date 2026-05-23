export const manifest = {
  label: 'Paint',
  kind: 'app',
  category: 'tool',
  icon: 'px-paint-brush',
  fileIcon: 'px-image',
  opens:   ['image'],
  creates: [{
    label: 'Image',
    type:  'image',
    defaultName:   'New Image',
    defaultRecord: { type: 'image', creator: 'paint', body: '' },
  }],
  module: () => import('./index.js'),
};
