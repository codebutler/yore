// Per-render `css` context holder. The renderer sets the active window's
// emotion `css()` for the duration of a render, and primitives read it so a
// Box's `style:{}` resolves against the right window's cache+sheet (each app
// window owns its own emotion instance — see emotion-css.ts).

let active: ((style: object) => string) | null = null;

export function withActiveCss<T>(css: (style: object) => string, fn: () => T): T {
  const prev = active;
  active = css;
  try {
    return fn();
  } finally {
    active = prev;
  }
}

export function activeCss(style: object): string {
  if (!active) throw new Error("activeCss called outside a window render scope");
  return active(style);
}
