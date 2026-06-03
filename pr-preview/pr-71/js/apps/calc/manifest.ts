// Calculator app manifest. Singleton tool app.
export const manifest = {
  id: "calc",
  title: "Calculator",
  /** VFS bundle name: /Apps/Tools/Calc.app (differs from title "Calculator"). */
  bundleName: "Calc",
  icon: "calculator",
  kind: "app" as const,
  category: "tool" as const,
};
