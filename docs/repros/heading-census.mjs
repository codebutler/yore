// Run in the desktop page with the repository-pinned agent-browser
// (?user=X&saver=0&welcome=0). census() lists every real <h1>/<h2> element in
// the document and in every open shadow root, with the window app that hosts
// it and its computed colour/font/transform — what a global `h1`/`h2` rule in
// the base sheet can reach. page(html) opens Page on a document and returns the
// window's rectangle for a screenshot.
export function census() {
  const found = [];
  const walk = (root, app) => {
    for (const element of root.querySelectorAll('*')) {
      const host = element.closest?.('.yore-window')?.getAttribute('app') ?? app;
      if (element.tagName === 'H1' || element.tagName === 'H2') {
        const style = getComputedStyle(element);
        found.push({
          app: host,
          tag: element.tagName,
          text: element.textContent.trim().slice(0, 24),
          color: style.color,
          font: style.fontFamily.split(',')[0],
          transform: style.textTransform,
        });
      }
      if (element.shadowRoot) walk(element.shadowRoot, host);
    }
  };
  walk(document, null);
  return found;
}

export async function page(html) {
  const apps = await import('/sdk/system/apps.ts');
  const files = await import('/sdk/system/files.ts');
  await apps.quitApp('page');
  const path = '/Home/Documents/Heading rules';
  await files.write(path, { type: 'page', creator: 'page', body: html });
  await (await apps.loadAppModule('page')).openFile({ path });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const win = document.querySelector('.yore-window[app="page"]');
  const rect = win.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}
