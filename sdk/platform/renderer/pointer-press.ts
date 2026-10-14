// One number per physical pointer-down, shared by every renderer on the page,
// so `PointerDownReport.press` never collides between two renderers that feed
// the same environment.

let last = 0;

export function nextPointerPress(): number {
  return ++last;
}
