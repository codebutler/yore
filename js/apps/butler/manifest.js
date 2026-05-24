export const manifest = {
  label: 'Butler',
  kind: 'app',
  category: 'tool',
  icon: 'px-robot-face-happy',
  description: 'AI assistant that can open apps and answer questions.',
  keywords: ['ai', 'assistant', 'chat', 'chatbot', 'llm', 'agent', 'helper', 'gpt', 'claude'],
  module: () => import('./index.js'),
};
