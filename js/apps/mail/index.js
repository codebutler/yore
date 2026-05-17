import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

let booted = false;

export function isVisible() {
  return false;
}

export async function show() {
  if (!booted) booted = true;
}

export function hide() {
}

export function openFile() {
}
