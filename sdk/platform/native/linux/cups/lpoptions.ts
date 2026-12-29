// The user's own printer among all, in the file where CUPS's programs and
// every other keep and read it (`~/.cups/lpoptions`): a line for each printer
// with options of its own, and `Default` before the one that is taken when
// none is named.

const LINE = /^\s*(dest|default)\s+(\S+)\s*(.*)$/i;

export function defaultOf(options: string): string | null {
  for (const line of options.split("\n")) {
    const [, kind = "", name = ""] = LINE.exec(line) ?? [];
    // `name/instance` is a printer with options of another name.
    if (kind.toLowerCase() === "default") return name.split("/")[0] ?? null;
  }
  return null;
}

/** The file with `printer` as the default, or none; every other line and
 *  option as they were. */
export function withDefault(options: string, printer: string | null): string {
  let isSet = printer === null;
  const lines = options.split("\n").flatMap((line) => {
    const [, kind, name = "", rest = ""] = LINE.exec(line) ?? [];
    if (!kind) return line.trim() ? [line] : [];
    if (name === printer) {
      isSet = true;
      return [`Default ${name}${rest && ` ${rest}`}`];
    }
    // A line with neither a name of its own nor options says nothing.
    return kind.toLowerCase() === "default" && !rest && !name.includes("/")
      ? []
      : [`Dest ${name}${rest && ` ${rest}`}`];
  });
  if (!isSet && printer !== null) lines.push(`Default ${printer}`);
  return lines.map((line) => `${line}\n`).join("");
}
