// Run with Bun on the target Mac. Merge the emitted FFI profile into the app profile.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";

const destination = process.argv[2];
if (!destination) throw new Error("Expected an output directory");
const out = resolve(destination);
mkdirSync(out, { recursive: true });
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const assembly = [".section __TEXT,__const"];
const declarations = [];
const faces = [];
const paths = new Set([...coreFontFilePaths(), ...process.argv.slice(3)]);
for (const [index, path] of Array.from(paths).entries()) {
  const source = resolve(root, path);
  const size = statSync(source).size;
  if (size < 1 || size > 0x7fffffff) throw new Error(`Unsupported asset size: ${path}`);
  const symbol = `calc_face_${String(index)}`;
  assembly.push(`.globl _${symbol}`, `_${symbol}:`, `.incbin ${JSON.stringify(source)}`);
  declarations.push(`extern const uint8_t ${symbol}[];`);
  faces.push(`  { ${JSON.stringify(path)}, ${symbol}, ${String(size)} },`);
}
writeFileSync(join(out, "fonts.s"), assembly.join("\n") + "\n");
writeFileSync(
  join(out, "faces.inc"),
  declarations.join("\n") +
    "\nstatic const struct face faces[] = {\n" +
    faces.join("\n") +
    "\n};\n",
);
const reader = fileURLToPath(new URL("./read.c", import.meta.url));
const libraries = [join(out, "fonts.o"), join(out, "font-reader.o")] as const;
execFileSync("clang", ["-c", join(out, "fonts.s"), "-o", libraries[0]]);
execFileSync("clang", ["-c", reader, "-I", out, "-o", libraries[1]]);
writeFileSync(
  join(out, "fonts.ffi.json"),
  JSON.stringify(
    {
      ffi_format: 7,
      functions: [
        {
          name: "calc_read_font",
          symbol: "calc_read_font",
          params: ["string", "mutable-bytes"],
          returns: "i32",
        },
      ],
      libraries,
    },
    null,
    2,
  ) + "\n",
);
