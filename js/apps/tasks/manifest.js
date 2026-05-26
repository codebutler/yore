export const manifest = {
  label: 'Tasks',
  kind: 'app',
  category: 'tool',
  icon: 'px-clipboard-note',
  description: 'To-do list with due dates and reminders.',
  keywords: ['todo', 'to-do', 'tasks', 'reminders', 'checklist', 'list', 'chores', 'errands'],
  module: () => import('./index.js'),
};
