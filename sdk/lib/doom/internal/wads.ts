// DOOM content policy, shared by every renderer/host.
const IWADS = new Set([
  "doom.wad",
  "doom1.wad",
  "doom2.wad",
  "plutonia.wad",
  "tnt.wad",
  "freedoom1.wad",
  "freedoom2.wad",
]);
export interface WadFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}
export function selectWads(shareware: Uint8Array, userWads: readonly WadFile[] = []) {
  const files = [{ name: "doom1.wad", bytes: shareware }];
  const seen = new Set(["doom1.wad"]);
  let iwad = "doom1.wad";
  for (const file of userWads) {
    const name = file.path.split("/").pop() ?? "";
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    files.push({ name, bytes: file.bytes });
    if (iwad === "doom1.wad" && IWADS.has(key)) iwad = name;
  }
  const pwads =
    iwad === "doom1.wad"
      ? []
      : files.filter((file) => !IWADS.has(file.name.toLowerCase())).map((file) => file.name);
  return {
    files: files.filter((file) => file.name === iwad || pwads.includes(file.name)),
    arguments: [
      "-iwad",
      iwad,
      "-window",
      "-nogui",
      "-2",
      ...(pwads.length ? ["-file", ...pwads] : []),
    ],
  };
}
