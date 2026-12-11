// Runs a test suite under the layout oracle (skia-layout-verify.ts): every
// flush of every test is compared with a full layout, and a difference throws.
//
//   bun test --preload ./sdk/platform/renderer/skia-layout-verify.preload.ts sdk/platform/renderer sdk/gui
import { setLayoutVerify } from "./skia-layout-verify.ts";

setLayoutVerify("throw");
