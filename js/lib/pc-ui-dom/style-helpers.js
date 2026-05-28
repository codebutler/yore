// classNameFor / styleStr — the variant + escape-hatch glue every
// widget uses to assemble its `class` and `style` attribute strings.
//
//   variant prop          → `${base}--${variant}` modifier class
//   active (bool/thunk)   → `is-active` flag class
//   className prop        → escape hatch (lint-discouraged)
//   style prop            → escape hatch (lint-discouraged)
//   span prop             → `grid-column: span N` shorthand for Grid children

export function classNameFor(p, base) {
  const cls = [base];
  if (p.variant) cls.push(`${base}--${p.variant}`);
  const active = typeof p.active === "function" ? p.active() : p.active;
  if (active) cls.push("is-active");
  if (p.className) cls.push(p.className);
  return cls.join(" ");
}

export function styleStr(p, extra) {
  const parts = [];
  if (extra) parts.push(extra);
  if (p.span) parts.push(`grid-column: span ${p.span}`);
  if (p.style) {
    for (const [k, v] of Object.entries(p.style)) {
      const kebab = k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      parts.push(`${kebab}: ${v}`);
    }
  }
  return parts.join("; ");
}
