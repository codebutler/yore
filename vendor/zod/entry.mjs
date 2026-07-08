// Re-export surface for cross-app scripting verb schemas
// (js/apps/<id>/scripting.ts). Zod is the runtime schema validator; consumers
// do `import { z } from "../../../vendor/zod/zod.mjs"`. Bundled by vendor/build.sh.
export { z } from "zod";
