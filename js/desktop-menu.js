// Right-click context menu on the desktop. Lists toys grouped into apps
// (windowed, no mutual exclusion) and live wallpapers (full-desktop
// effects/games, mutually exclusive with each other). Each item shows a
// checkmark when active. New entries: add to APPS or WALLPAPERS below.

import { startSnake, stopSnake, isSnakeActive } from './apps/snake/index.js';
import { startMatrix, stopMatrix, isMatrixActive } from './apps/matrix/index.js';
import { startConway, stopConway, isConwayActive } from './apps/conway/index.js';
import { startSnow, stopSnow, isSnowActive } from './apps/snow/index.js';
import { startSonar, stopSonar, isSonarActive } from './apps/sonar/index.js';
import { startArkanoid, stopArkanoid, isArkanoidActive } from './apps/arkanoid/index.js';
import { startChomp, stopChomp, isChompActive } from './apps/chomp/index.js';
import { startInvaders, stopInvaders, isInvadersActive } from './apps/invaders/index.js';
import { showPlayer, hidePlayer, isPlayerVisible } from './apps/player/index.js';
import { showCalculator, hideCalculator, isCalculatorVisible } from './apps/calculator/index.js';
import { showNotes, hideNotes, isNotesVisible } from './apps/notes/index.js';
import { startMines, stopMines, isMinesActive } from './apps/mines/index.js';
import { startTuring, stopTuring, isTuringActive } from './apps/turing/index.js';
import { startMandelbrot, stopMandelbrot, isMandelbrotActive } from './apps/mandelbrot/index.js';
import { wireContextMenuKeyboard } from './context-menu-keyboard.js';

const DESKTOP_GUARD = 'cb-window, cb-dock, cb-dock-icon, a, button, input, textarea, select, label, #content > h1';

const APPS = [
  {
    id: 'player',
    label: 'Player',
    isActive: isPlayerVisible,
    run: () => { isPlayerVisible() ? hidePlayer() : showPlayer(); },
  },
  {
    id: 'calculator',
    label: 'Calculator',
    isActive: isCalculatorVisible,
    run: () => { isCalculatorVisible() ? hideCalculator() : showCalculator(); },
  },
  {
    id: 'notes',
    label: 'Notes',
    isActive: isNotesVisible,
    run: () => { isNotesVisible() ? hideNotes() : showNotes(); },
  },
];

// Wallpaper run methods are toggles: clicking the active one turns it
// off. Starting one stops the others (mutual exclusion).
const WALLPAPERS = [
  {
    id: 'snake',
    label: 'Snake',
    isActive: isSnakeActive,
    stop: stopSnake,
    run: (x, y) => { stopOtherWallpapers('snake'); startSnake(x, y); },
  },
  {
    id: 'matrix',
    label: 'Matrix',
    isActive: isMatrixActive,
    stop: stopMatrix,
    run: () => { stopOtherWallpapers('matrix'); startMatrix(); },
  },
  {
    id: 'conway',
    label: 'Conway',
    isActive: isConwayActive,
    stop: stopConway,
    run: () => { stopOtherWallpapers('conway'); startConway(); },
  },
  {
    id: 'snow',
    label: 'Snow',
    isActive: isSnowActive,
    stop: stopSnow,
    run: () => { stopOtherWallpapers('snow'); startSnow(); },
  },
  {
    id: 'sonar',
    label: 'Sonar',
    isActive: isSonarActive,
    stop: stopSonar,
    run: () => { stopOtherWallpapers('sonar'); startSonar(); },
  },
  {
    id: 'arkanoid',
    label: 'Arkanoid',
    isActive: isArkanoidActive,
    stop: stopArkanoid,
    run: () => { stopOtherWallpapers('arkanoid'); startArkanoid(); },
  },
  {
    id: 'chomp',
    label: 'Chomp',
    isActive: isChompActive,
    stop: stopChomp,
    run: () => { stopOtherWallpapers('chomp'); startChomp(); },
  },
  {
    id: 'invaders',
    label: 'Invaders',
    isActive: isInvadersActive,
    stop: stopInvaders,
    run: () => { stopOtherWallpapers('invaders'); startInvaders(); },
  },
  {
    id: 'mines',
    label: 'Mines',
    isActive: isMinesActive,
    stop: stopMines,
    run: () => { stopOtherWallpapers('mines'); startMines(); },
  },
  {
    id: 'turing',
    label: 'Turing',
    isActive: isTuringActive,
    stop: stopTuring,
    run: () => { stopOtherWallpapers('turing'); startTuring(); },
  },
  {
    id: 'mandelbrot',
    label: 'Mandelbrot',
    isActive: isMandelbrotActive,
    stop: stopMandelbrot,
    run: () => { stopOtherWallpapers('mandelbrot'); startMandelbrot(); },
  },
];

const SECTIONS = [
  { header: 'APPS',            items: APPS },
  { header: 'LIVE WALLPAPERS', items: WALLPAPERS },
];

function stopOtherWallpapers(keepId) {
  for (const w of WALLPAPERS) {
    if (w.id !== keepId && w.isActive()) w.stop();
  }
}

function dispatchItem(item, x, y) {
  // Wallpapers toggle off when re-picked. Apps just run.
  if (WALLPAPERS.includes(item) && item.isActive()) { item.stop(); return; }
  item.run(x, y);
}

const MENU_ID = 'desktop-context-menu';

export function initDesktopMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY);
  });
}

// Holds the live unregister-keyboard fn so closeMenu() can tear it down
// even when triggered from outside (outside-click, Escape, or item click).
let activeUnregister = null;
function closeMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  const m = document.getElementById(MENU_ID);
  if (m) m.remove();
}

function openMenu(x, y) {
  closeMenu();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  const kbItems = [];
  for (const section of SECTIONS) {
    const header = document.createElement('div');
    header.className = 'cb-context-menu-header';
    header.textContent = section.header;
    menu.appendChild(header);

    const sorted = [...section.items].sort((a, b) => a.label.localeCompare(b.label));
    for (const item of sorted) {
      const el = document.createElement('div');
      el.className = 'cb-context-menu-item';
      if (item.isActive()) el.classList.add('is-current');
      el.textContent = item.label;
      // Fire on pointerdown to win the race with the outside-click closer.
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        dispatchItem(item, x, y);
      });
      menu.appendChild(el);
      kbItems.push({ el, label: item.label, activate: () => dispatchItem(item, x, y) });
    }
  }

  document.body.appendChild(menu);
  // Clamp after mount so we know the real menu size.
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - rect.height - 8) + 'px';

  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeMenu);

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      closeMenu();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}
