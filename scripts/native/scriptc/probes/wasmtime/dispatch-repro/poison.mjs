export function poison(v) {
  for (const k of Object.keys(v)) v[k] = 1;
  return v;
}
