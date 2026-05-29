// Sheet registry, mirror of pc-ui-dom/sheets.js. Canvas widgets push the
// shared library CSS here at module-evaluation time; defineApp adopts
// the lot into the cb-body shadow root so paint.js's variant probe
// reads the same styles the DOM backend uses.

const sheets = [];

export function registerSheet(sheetPromise) {
  sheets.push(sheetPromise);
}

export function getSheets() {
  return sheets.slice();
}
