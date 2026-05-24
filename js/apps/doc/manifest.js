export const manifest = {
  label: 'Doc',
  kind: 'app',
  category: 'work',
  icon: 'px-pen-square',
  fileIcon: 'px-file-text',
  description: 'Rich-text word processor.',
  keywords: ['word processor', 'document', 'writing', 'doc', 'rich text', 'word', 'pages', 'writer'],
  opens:   ['doc'],
  creates: [{
    label: 'Document',
    type:  'doc',
    defaultName:   'New Document',
    defaultRecord: { type: 'doc', creator: 'doc', body: '<p></p>' },
  }],
  module: () => import('./index.js'),
};
