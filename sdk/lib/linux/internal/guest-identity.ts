function unixName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[0-9]/, "u$&")
    .slice(0, 32)
    .replace(/-+$/, "");
}

// Debian trixie base users and groups that can collide with a sanitized name.
export const RESERVED_USER_NAMES: ReadonlySet<string> = new Set([
  "root",
  "daemon",
  "bin",
  "sys",
  "sync",
  "games",
  "man",
  "lp",
  "mail",
  "news",
  "uucp",
  "proxy",
  "www-data",
  "backup",
  "list",
  "irc",
  "nobody",
  "adm",
  "tty",
  "disk",
  "kmem",
  "dialout",
  "fax",
  "voice",
  "cdrom",
  "floppy",
  "tape",
  "sudo",
  "audio",
  "dip",
  "operator",
  "src",
  "shadow",
  "utmp",
  "video",
  "sasl",
  "plugdev",
  "staff",
  "users",
  "nogroup",
  "netdev",
  "input",
  "sgx",
  "kvm",
  "render",
  "crontab",
  "messagebus",
  "systemd-journal",
  "systemd-network",
  "systemd-resolve",
  "systemd-timesync",
  "polkitd",
]);

export function unixUserName(screenName: string): string {
  const name = unixName(screenName);
  return name && !RESERVED_USER_NAMES.has(name) ? name : "user";
}

export function unixHostName(computerName: string): string {
  return unixName(computerName.replace(/'/g, "")) || "yore";
}
