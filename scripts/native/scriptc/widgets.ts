// Direct imports avoid pulling in the entire public toolkit barrel.
// This first gate constructs our real widgets; it does not paint a window.
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { Button } from "../../../sdk/gui/internal/widgets/button.ts";

const root = new Box().flow("row").w(180).h(100).child(new Button("Native GPU"));
if (root.getFlow() !== "row") throw new Error("Widget construction failed");
root.dispose();
console.log("widgets constructed and disposed");
