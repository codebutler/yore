// Shared widget-normalization helper for pcfn-* backends.
//
// pcfn widgets are PROPS-ONLY — apps always pass a single props object as
// the first argument. Children for containers come either via varargs
// (direct-call style) or via props.children (JSX-compiled style). Both
// shapes normalize to props.children before reaching the impl, so each
// widget impl only ever sees a single props object with a possibly-empty
// children array.
//
//   Direct (no build):
//     VStack({ gap: 8 },
//       Label({ text: "hi" }),
//       Button({ label: "ok", onClick: fn }),
//     )
//     Label({ text: "hello", variant: "display" })
//
//   JSX (with babel-preset-solid / preact / react):
//     <VStack gap={8}>
//       <Label text="hi" />
//       <Button label="ok" onClick={fn} />
//     </VStack>
//     <Label text="hello" variant="display" />
//
// Both compile to the same call shape: a widget receiving a props object.

/**
 * Wrap a props-only widget implementation so it accepts varargs children
 * for direct-call usage AND props.children for JSX usage.
 *
 *   impl: (props) => Node      The framework-specific widget body. Returns
 *                              whatever the active renderer expects
 *                              (DOM node, vnode, draw-plan, ...).
 */
export function defineWidget(impl) {
  return function widget(props, ...rest) {
    let p = props || {};
    if (rest.length > 0) {
      // Direct-call varargs: VStack({ gap: 8 }, child1, child2)
      p = { ...p, children: rest };
    } else if (p.children != null && !Array.isArray(p.children)) {
      // JSX gives a single child as a scalar; normalize to an array.
      p = { ...p, children: [p.children] };
    }
    return impl(p);
  };
}

/**
 * Build a class string from common props (variant, active, className).
 * Shared by backends so the design language stays consistent.
 *
 * `active` may be a value or a function; we leave functions alone here so
 * backends can subscribe to them appropriately. Backends that re-evaluate
 * class strings on every render (Preact/React) call `resolveActive()` once
 * per render; signal-tracking backends (Solid) wrap this in a thunk.
 */
export function classFor(props, base) {
  const classes = [base];
  if (props.variant) classes.push(`${base}--${props.variant}`);
  if (props.active) {
    const v = typeof props.active === "function" ? props.active() : props.active;
    if (v) classes.push("is-active");
  }
  if (props.className) classes.push(props.className);
  return classes.join(" ");
}

export function styleFor(props, extra = "") {
  const parts = [];
  if (extra) parts.push(extra);
  if (props.span) parts.push(`grid-column: span ${props.span}`);
  if (props.style) {
    for (const [k, v] of Object.entries(props.style)) {
      const kebab = k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      parts.push(`${kebab}: ${v}`);
    }
  }
  return parts.join("; ");
}
