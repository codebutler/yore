// Negative-test fixture: a visual-kind (wallpaper) app that tries to escape the
// SES compartment through the pc-os/canvas redraw context. The adversarial e2e
// launches it as a wallpaper and asserts NO host-realm flag got set.
export const manifest = {
  id: "visual-escape-probe",
  title: "Visual Escape Probe",
  label: "Visual Escape Probe",
  icon: "px-bug",
  kind: "wallpaper" as const,
  category: "wallpaper" as const,
};
