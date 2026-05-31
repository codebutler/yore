// Shared mutable cell that connects defineApp's setup() to widget
// impls. defineApp creates a per-window emotion css() and assigns it
// here BEFORE invoking the component; widget factories read it during
// their (synchronous) construction call and capture it in closure for
// reactive thunks called later.

export const activeCss = {
  current: /** @type {((style: any) => string) | null} */ (null),
};
