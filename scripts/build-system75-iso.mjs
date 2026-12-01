import { readFileSync } from "node:fs";
import { writeDisc } from "./lib/write-disc.mjs";

const name = "System-7.5.HD.dsk.gz";
const disk = readFileSync(new URL(`../infra/package-inputs/system75/${name}`, import.meta.url));
writeDisc(process.argv[2] ?? "system75.iso", "SYSTEM75", { [name]: disk });
