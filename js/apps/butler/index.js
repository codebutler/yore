import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountWindow, getSingletonWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';

export function create() {
  function butlerWin() { return getSingletonWindow('butler'); }

  function isVisible() {
    const w = butlerWin();
    return !!(w && !w.classList.contains('minimized'));
  }

  async function show() {
    const win = await mountWindow({
      app: 'butler',
      title: 'Butler',
      singleton: true,
      width: 720,
      height: 480,
      minWidth: 480,
      minHeight: 320,
      body: () => loadTemplate('js/apps/butler/template.html', 'tpl-butler'),
      setup: (w) => { w._butler = {}; },   // filled in by Task 6
    });
    showWindowGroup(win);
  }

  function hide() {
    const w = butlerWin();
    if (w) hideWindowGroup(w);
  }

  function quit() {
    // Task 5 will tear down the inference worker here.
  }

  return { show, hide, isVisible, quit };
}
