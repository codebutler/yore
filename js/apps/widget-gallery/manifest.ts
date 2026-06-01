// Widget Gallery app — the v2 pixel-parity gallery surface (plan
// docs/superpowers/plans/2026-06-01-widget-pixel-parity.md). Renders EVERY
// manifest widget (scripts/visual/widgets/manifest.mjs) in its OWN fixed-size
// [data-widget="<id>"] cell at the manifest size, so the capture harness can
// shoot each cell and diff it against the v1 gallery.
export const manifest = {
  id: "widget-gallery",
  title: "Widget Gallery",
  icon: "list-box",
  kind: "app" as const,
};
