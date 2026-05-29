// Widget props normalization — same shape as pc-ui-dom/define-widget.js.
// Varargs children → props.children; JSX-style single-child scalar gets
// arrayified.

export function defineWidget(impl) {
  return function widget(props, ...rest) {
    let p = props || {};
    if (rest.length > 0) {
      p = { ...p, children: rest };
    } else if (p.children != null && !Array.isArray(p.children)) {
      p = { ...p, children: [p.children] };
    }
    return impl(p);
  };
}
