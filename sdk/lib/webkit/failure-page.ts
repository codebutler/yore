// The page shown in place of one that did not come, or whose process ended:
// it says what happened and has Reload, which asks for the address again. The
// button asks the app for that: a page has no right to send itself anywhere.
const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** What the button leads to; only a press gets it to the app. */
export const RELOAD = "yore-page:reload";

export function failurePage(title: string, why: string, address: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<title>${escaped(title)}</title>
<body>
<center><font face="sans-serif">
<br><br>
<h2>${escaped(title)}</h2>
<p>${escaped(why)}</p>
<p>${escaped(address)}</p>
<button onclick="location.href='${RELOAD}'">Reload</button>
</font></center>
</body>
</html>`;
}
