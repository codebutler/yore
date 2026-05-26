export const manifest = {
  label: 'Paint',
  kind: 'app',
  category: 'tool',
  icon: 'px-paint-brush',
  fileIcon: 'px-image',
  description: 'Pixel image editor.',
  keywords: ['paint', 'draw', 'image', 'picture', 'art', 'drawing', 'painting', 'pixel', 'photoshop', 'editor'],
  opens:   ['image'],
  creates: [{
    label: 'Image',
    type:  'image',
    defaultName:   'New Image',
    defaultRecord: { type: 'image', creator: 'paint', body: '' },
  }],
  module: () => import('./index.js'),
};
