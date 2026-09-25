// Where program code lives: the apps, the desktop shell, and the sdk areas
// programs build on. Gates that used to walk js/ walk these instead, so a
// module keeps its checks when the tree reorganization moves it out of js/
// (docs/superpowers/plans/2026-09-24-ts-tree-reorg.md). sdk/gui (the toolkit)
// and sdk/platform (the browser realization) have gates of their own.

export const PROGRAM_ROOTS = [
  "js",
  "apps",
  "shell",
  "sdk/std",
  "sdk/system",
  "sdk/net",
  "sdk/lib",
  "sdk/wren",
];

/** Is a repo-relative path program code? */
export const isProgramPath = (/** @type {string} */ path) =>
  PROGRAM_ROOTS.some((r) => path === r || path.startsWith(`${r}/`));
