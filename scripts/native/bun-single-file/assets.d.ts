// `import x from "…" with { type: "file" }` gives the embedded file's path
// ($bunfs inside a compiled executable). These scripts sit outside every
// tsconfig, so they reference this file directly.
declare module "*.ttf" {
  const path: string;
  export default path;
}
declare module "*.wasm" {
  const path: string;
  export default path;
}
