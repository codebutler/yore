// desktop-entries.js — freedesktop .desktop parsing for the guest app launcher.
//
// The linux image carries the guest system profile's share/applications as
// REAL FILES at /applications on the mounted ISO (raw freedesktop data, no
// generated manifest — see nix-wasm userspace/linux-image.nix). The host reads
// them through the ordinary VFS and this module turns the text into launcher
// entries for the Linux tray menu.
//
// Pure browser-free leaf module (bun-tested): text in, objects out. The VFS
// walk lives in js/packages/linux-channel.js; the menu lives in the Linux app.

/**
 * Parse one .desktop file's text. Only the [Desktop Entry] group is read;
 * localized keys (Name[fr]=…) are ignored in favor of the plain key.
 * @param {string} text
 * @returns {{ type: string, name: string, comment: string, icon: string,
 *             exec: string, noDisplay: boolean, terminal: boolean }}
 */
export function parseDesktopEntry(text) {
  const out = {
    type: "",
    name: "",
    comment: "",
    icon: "",
    exec: "",
    noDisplay: false,
    terminal: false,
  };
  let inEntry = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inEntry) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    switch (key) {
      case "Type":
        out.type = value;
        break;
      case "Name":
        out.name = value;
        break;
      case "Comment":
        out.comment = value;
        break;
      case "Icon":
        out.icon = value;
        break;
      case "Exec":
        out.exec = value;
        break;
      case "NoDisplay":
        out.noDisplay = value === "true";
        break;
      case "Terminal":
        out.terminal = value === "true";
        break;
    }
  }
  return out;
}

/**
 * Turn an Exec= line into a plain shell command: strip the freedesktop field
 * codes (%f %F %u %U %i %c %k, and literal %%) a launcher without a file/URL
 * context must drop, then collapse whitespace.
 * @param {string} exec
 * @returns {string}
 */
export function execToCommand(exec) {
  return exec
    .replace(/%%/g, "%")
    .replace(/ ?%[fFuUick]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Collect launchable applications from a set of .desktop files: keep
 * Type=Application entries with a Name and an Exec, drop NoDisplay and
 * Terminal entries (the launcher maps Wayland windows, not TUIs), sort by
 * name.
 * @param {{ file: string, text: string }[]} files
 * @returns {{ name: string, comment: string, icon: string, cmd: string, file: string }[]}
 */
export function collectApplications(files) {
  const apps = [];
  for (const { file, text } of files) {
    const e = parseDesktopEntry(text);
    if (e.type !== "Application" || e.noDisplay || e.terminal) continue;
    const cmd = execToCommand(e.exec);
    if (!e.name || !cmd) continue;
    apps.push({ name: e.name, comment: e.comment, icon: e.icon, cmd, file });
  }
  apps.sort((a, b) => a.name.localeCompare(b.name));
  return apps;
}
