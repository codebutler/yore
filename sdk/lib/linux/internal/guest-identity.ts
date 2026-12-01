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

const RESERVED_USER_NAMES = new Set(["root", "daemon", "bin", "sys", "nobody"]);

export function unixUserName(screenName: string): string {
  const name = unixName(screenName);
  return name && !RESERVED_USER_NAMES.has(name) ? name : "user";
}

export function unixHostName(computerName: string): string {
  return unixName(computerName.replace(/'/g, "")) || "yore";
}
