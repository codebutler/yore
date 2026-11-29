export function poison(v) {
  // oxlint-disable-next-line typescript/no-unsafe-argument, typescript/no-unsafe-member-access -- An untyped computed write is the exact compiler regression stimulus; adding a contract invalidates the repro.
  for (const k of Object.keys(v)) v[k] = 1;
  // oxlint-disable-next-line typescript/no-unsafe-return -- Preserve the original untyped result flowing into the paired p1 probe.
  return v;
}
