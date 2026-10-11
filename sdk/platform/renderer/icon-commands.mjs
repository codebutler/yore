// A tiny, versioned draw-command format shared by the service worker and Skia.
// 1 = fill an SVG path with the current color. More operations can be added
// without changing the file wrapper or duplicating artwork.
export function decodeIconCommands(source) {
  const lines = source.trim().split(/\r?\n/);
  if (lines[0] !== "YORE-ICON/1") throw new Error("Unsupported icon command version");
  const viewBox =
    /^viewBox: (-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/.exec(
      lines.find((line) => line.startsWith("viewBox: ")) ?? "",
    );
  const data = /^data: ([A-Za-z0-9+/=]+)$/.exec(
    lines.find((line) => line.startsWith("data: ")) ?? "",
  );
  if (!viewBox || !data || Number(viewBox[3]) <= 0 || Number(viewBox[4]) <= 0)
    throw new Error("Invalid icon command header");
  const raw = atob(data[1]);
  const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
  const paths = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset++];
    if (opcode !== 1 || offset + 2 > bytes.length) throw new Error("Invalid icon draw command");
    const length = (bytes[offset++] << 8) | bytes[offset++];
    if (!length || offset + length > bytes.length) throw new Error("Invalid icon path length");
    const path = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(offset, offset + length),
    );
    if (!/^[Mm]/.test(path)) throw new Error("Invalid icon path");
    paths.push(path);
    offset += length;
  }
  if (!paths.length) throw new Error("Empty icon command stream");
  return { viewBox: viewBox.slice(1).join(" "), paths };
}

export function iconCommandsToSvg(source) {
  const { viewBox, paths } = decodeIconCommands(source);
  const escape = (value) =>
    value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="currentColor">${paths.map((path) => `<path d="${escape(path)}"/>`).join("")}</svg>`;
}
