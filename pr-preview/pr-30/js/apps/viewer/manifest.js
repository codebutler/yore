export const manifest = {
  label: 'Viewer',
  kind: 'app',
  category: 'work',
  icon: 'px-file-text',
  fileIcon: 'px-file-text',
  description: 'PDF document viewer.',
  keywords: ['pdf', 'document', 'reader', 'preview', 'acrobat', 'view', 'book'],
  module: () => import('./index.js'),
};
