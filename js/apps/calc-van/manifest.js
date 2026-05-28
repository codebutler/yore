// Van/VanX-flavored variant of the calculator. Same UI + state machine
// as the stock calc app; the difference is in the rendering pipeline —
// reactive bindings (Van tag builders + a VanX reactive state proxy)
// instead of a manual render() function. Kept side-by-side with `calc`
// as an exploration of using Van/VanX for app code.

export const manifest = {
  label: "Calc (Van)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator built with Van/VanX reactive bindings.",
  keywords: ["calculator", "math", "arithmetic", "van", "vanx", "reactive"],
  module: () => import("./index.js"),
};
