// The name Make App gives the version it keeps: "Made Bill Splitter v3".
// Making an app is a moment worth coming back to (the project exactly as
// the app on the Start menu was built from it), so the file's history keeps
// that state as a named version — never thinned out. The number counts the
// makes of that app name already in the history.

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The label for the next make of `appName`, given the labels already in
 *  the file's history. */
export function madeVersionLabel(appName: string, labels: readonly (string | null | undefined)[]) {
  const name = appName.trim() || "App";
  const re = new RegExp(`^Made ${escape(name)} v(\\d+)$`);
  let last = 0;
  for (const l of labels) {
    const m = l ? re.exec(l) : null;
    if (m) last = Math.max(last, Number(m[1]));
  }
  return `Made ${name} v${String(last + 1)}`;
}
