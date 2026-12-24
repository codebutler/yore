// Which files no versions are kept of, wherever they are: keys, keyrings,
// passwords that programs keep, and the stores of password managers. A copy of
// one outside its folder would be one more place to guard. Pure.

/** In the home folder: folders, and single files. */
const SECRET_PLACES = [
  ".ssh",
  ".aws",
  ".docker",
  ".kube",
  ".config/gh",
  ".config/git/credentials",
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

/** Keys, and the files password managers keep anywhere. (Not `.key`, which is
 *  Keynote's ending too: `isSecret`.) */
const SECRET_KIND = /\.(pem|p12|pfx|kdbx?|psafe3|agilekeychain|opvault|keychain|keychain-db)$/i;
/** What programs keep passwords in, browsers among them. */
const SECRET_NAME =
  /^(\.netrc|\.git-credentials|\.pgpass|logins(-backup)?\.json|key[34]\.db|signons\.sqlite|Login Data( For Account)?(-journal)?)$/;

/** The most of a file `isSecret` looks at. */
export const KEY_LINE = 100;
/** How a ZIP begins, as a presentation of Keynote's does. (Its older ones are
 *  folders.) */
const ZIP = [0x50, 0x4b, 0x03, 0x04];

/** Whether the file at `path` is where keys and passwords are kept. */
export function keepsSecrets(path: string, home: string): boolean {
  if (path.split("/").some((part) => SECRET_KIND.test(part) || SECRET_NAME.test(part))) return true;
  return SECRET_PLACES.some((place) => `${path}/`.startsWith(`${home}/${place}/`));
}

export const isNamedKey = (path: string): boolean => /\.key$/i.test(path);

/** Whether the file at `path` that begins so holds a key: a private key of any
 *  name, and whatever is named `.key` and is no presentation. */
export function isSecret(path: string, start: Uint8Array): boolean {
  return (isNamedKey(path) && !ZIP.every((byte, at) => start[at] === byte)) || isPrivateKey(start);
}

export function isPrivateKey(start: Uint8Array): boolean {
  const line = new TextDecoder().decode(start.subarray(0, KEY_LINE));
  return /^\uFEFF?\s*(-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----|PuTTY-User-Key-File-\d)/.test(
    line,
  );
}
