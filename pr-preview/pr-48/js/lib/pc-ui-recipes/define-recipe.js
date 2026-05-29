// Chakra-v2-shaped recipe definition. Returns a function that, given
// variant / size props, returns a merged style object. Both pc-ui-dom
// and pc-ui-canvas widget impls consume the same merged object.
//
//   defineStyleConfig({
//     baseStyle: { ... },
//     variants:  { name1: {...}, name2: {...} },
//     sizes:     { sm: {...}, md: {...} },
//     defaultProps: { variant: 'name1', size: 'md' },
//     compoundVariants: [{ variant: 'x', size: 'lg', css: {...} }],
//   })
//
// State branches use Emotion's native nested-selector syntax inside the
// style objects:
//   '&:hover':      pointer hover
//   '&:active':     pointer pressed
//   '&.is-active':  our class-based "on/selected" state
//
// DOM backend hands the merged object straight to emotion.css(); canvas
// backend walks the object and picks the right branch based on its own
// state lookup. No translator — both backends speak Emotion's idiom.

export function defineStyleConfig(cfg) {
  const baseStyle = cfg.baseStyle || {};
  const variants = cfg.variants || {};
  const sizes = cfg.sizes || {};
  const defaultProps = cfg.defaultProps || {};
  const compoundVariants = cfg.compoundVariants || [];

  return function resolve(props) {
    const p = { ...defaultProps, ...props };
    const merged = clone(baseStyle);
    if (p.variant && variants[p.variant]) deepMerge(merged, variants[p.variant]);
    if (p.size && sizes[p.size]) deepMerge(merged, sizes[p.size]);
    for (const cv of compoundVariants) {
      const matches = Object.keys(cv).every((k) => k === "css" || cv[k] === p[k]);
      if (matches && cv.css) deepMerge(merged, cv.css);
    }
    return merged;
  };
}

function clone(o) {
  return deepMerge({}, o);
}

// Merge `b` into `a` in-place. Plain objects (including '&:hover',
// '&.is-active' selector blocks) recurse; everything else overwrites.
function deepMerge(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (isPlainObject(v) && isPlainObject(a[k])) deepMerge(a[k], v);
    else if (isPlainObject(v)) a[k] = clone(v);
    else a[k] = v;
  }
  return a;
}

function isPlainObject(v) {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
