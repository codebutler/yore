// Re-export surface for js/wrench-runtime/project-yaml.ts, which READS
// Wrench project files (.wrench) with it. Writing is pc's own canonical
// emitter (same module), so only the parser is exported. Bundled (with all
// deps inlined) into vendor/yaml/yaml.mjs by vendor/build.sh.

export { parse } from "yaml";
