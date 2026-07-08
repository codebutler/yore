// Types for the vendored zod bundle (zod.mjs). Re-exports zod's own
// declarations; zod is a devDependency so node_modules/zod is present at
// typecheck time. Runtime uses the bundled zod.mjs.
export { z } from "zod";
