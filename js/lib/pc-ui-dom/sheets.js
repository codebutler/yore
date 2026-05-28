// Sheet registry. Each widget module imports its style.css via
// importCss and pushes the resulting CSSStyleSheet promise here at
// module-evaluation time. defineApp passes the full list to mountWindow,
// which adopts them into the cb-body shadow root.
//
// Since `pc-ui-dom/index.js` re-exports every widget, importing the
// barrel evaluates every widget module and registers every sheet.
// Apps that want a leaner adopt-set can import widgets directly from
// their per-widget paths (e.g. `.../vstack/index.js`) — only the
// modules they touch register sheets.

const sheets = [];

export function registerSheet(sheetPromise) {
  sheets.push(sheetPromise);
}

export function getSheets() {
  return sheets.slice();
}
