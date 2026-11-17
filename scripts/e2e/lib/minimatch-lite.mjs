// Tiny glob matcher for the guest-filter regression check.
// Only needs exact paths, `*` (one segment), and `**` (any depth) — the shapes
// used in e2e.yml's paths-filter rules. Not a full micromatch port.

/** @param {string} path @param {string} pattern */
export function minimatch(path, pattern) {
  if (!pattern.includes("*") && !pattern.includes("?")) return path === pattern;
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === "*" && pattern[i + 1] === "*") {
      // `/**` at end → empty or /rest; `**` elsewhere → anything
      re += ".*";
      i++;
      continue;
    }
    if (c === "*") {
      re += "[^/]*";
      continue;
    }
    if (c === "?") {
      re += "[^/]";
      continue;
    }
    if (/[.+^${}()|[\]\\]/.test(c)) re += "\\" + c;
    else re += c;
  }
  return new RegExp("^" + re + "$").test(path);
}
