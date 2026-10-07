// Run in the desktop page with the repository-pinned agent-browser
// (?user=X&saver=0&welcome=0). measure(html) opens Page on the document and
// returns each top-level block's box relative to the editor content, plus the
// computed typography and colour the native profile compiler must reproduce.
export async function measure(html) {
  const apps = await import('/sdk/system/apps.ts');
  const files = await import('/sdk/system/files.ts');
  await apps.quitApp('page');
  const path = '/Home/Documents/Rich block margins';
  await files.write(path, { type: 'page', creator: 'page', body: html });
  await (await apps.loadAppModule('page')).openFile({ path });
  const find = (root = document) => {
    for (const element of root.querySelectorAll('*')) {
      if (element.classList.contains('write-editor')) return element;
      if (element.shadowRoot) {
        const found = find(element.shadowRoot);
        if (found) return found;
      }
    }
  };
  let editor;
  for (let i = 0; i < 100 && !(editor = find())?.children.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (!editor) throw new Error('Missing rich projection');
  editor.style.width = '200px';
  const origin = editor.getBoundingClientRect();
  const style = getComputedStyle(editor);
  return {
    root: { padding: style.padding, font: style.font, color: style.color },
    blocks: [...editor.children].map((element) => {
      const rect = element.getBoundingClientRect();
      const computed = getComputedStyle(element);
      return {
        tag: element.tagName,
        top: rect.top - origin.top,
        height: rect.height,
        margin: computed.margin,
        font: computed.font,
        color: computed.color,
        letterSpacing: computed.letterSpacing,
        textTransform: computed.textTransform,
      };
    }),
    contentHeight: editor.scrollHeight,
  };
}
