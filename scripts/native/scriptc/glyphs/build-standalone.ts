// Compatibility entry for the original Glyphs build command.
import { buildApp } from "../standalone/build-app.ts";
await buildApp("glyphs", process.argv.slice(2));
