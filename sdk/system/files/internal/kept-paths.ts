// Which files no versions are kept of, wherever they are: keys, keyrings and
// the stores of password managers. A copy of one outside its folder would be
// one more place to guard. Pure.

/** In the home folder. */
const SECRET_FOLDERS = [
  ".ssh",
  ".gnupg",
  ".pki",
  ".password-store",
  ".op",
  ".keepass",
  ".local/share/keyrings",
  ".local/share/kwalletd",
  ".local/share/gopass",
  ".local/share/pass",
  ".config/1Password",
  ".config/Bitwarden",
  ".config/Bitwarden CLI",
  ".config/KeePass",
  ".config/keepassxc",
  ".config/Proton Pass",
  ".config/Enpass",
  ".var/app/com.bitwarden.desktop",
  ".var/app/org.keepassxc.KeePassXC",
  "Library/Keychains",
  "Library/Application Support/1Password",
  "Library/Application Support/Bitwarden",
  "Library/Application Support/KeePassXC",
];

/** The files password managers keep anywhere. */
const SECRET_FILE = /\.(kdbx?|psafe3|agilekeychain|opvault|keychain|keychain-db)$/i;

/** Whether the file at `path` is where keys and passwords are kept. */
export function keepsSecrets(path: string, home: string): boolean {
  if (path.split("/").some((part) => SECRET_FILE.test(part))) return true;
  return SECRET_FOLDERS.some((folder) => path.startsWith(`${home}/${folder}/`));
}
