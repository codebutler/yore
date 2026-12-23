// Opening a folder of a file server: its address, which of its folders, and a
// name and password where it wants one. What is typed goes to the service that
// connects (sdk/platform/file-servers.ts), and is dropped here.
import {
  Box,
  Checkbox,
  Icon,
  Input,
  Notice,
  Select,
  Text,
  dangerColor,
  foregroundColor,
} from "../../sdk/gui/toolkit.ts";
import {
  fileServersHost,
  parseServerAddress,
  writeServerAddress,
  type ServerAddress,
  type ServerLogin,
} from "../../sdk/platform/file-servers.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import {
  alertDialog,
  customDialog,
  promptDialog,
  type DialogParent,
} from "../../sdk/system/dialog.ts";

const isWanted = (error: unknown) => error instanceof YoreError && error.code === "EACCES";
const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Asks who to be on `host`; null when it is called off. */
async function askLogin(
  host: string,
  user: string,
  refused: boolean,
  parent: DialogParent,
): Promise<ServerLogin | null> {
  const name = new Input().value(user).ariaLabel("Name");
  const password = new Input().type("password").ariaLabel("Password");
  const remember = new Checkbox("Keep the password in Secrets");
  const body = new Box()
    .flexCol()
    .gap(10)
    .w(340)
    .child(
      new Box()
        .flexRow()
        .gap(10)
        .child(new Icon("px-server", { box: 32, icon: 32, accent: 1 }).flexNone())
        .child(new Text(`${host} wants to know who you are there.`)),
    )
    .child(
      new Box()
        .flexCol()
        .gap(6)
        .child(new Text("Name").style("caption"))
        .child(name)
        .child(new Text("Password").style("caption"))
        .child(password),
    )
    .child(remember);
  if (refused)
    body.child(new Text("The name or the password was not taken.").foreground(dangerColor()));
  const dialog = customDialog({
    parent,
    title: `Connect to ${host}`,
    body,
    okLabel: "Connect",
    cancelLabel: "Cancel",
    initialFocus: user ? password : name,
  });
  if (!(await dialog.result())) return null;
  return {
    user: name.getValue().trim(),
    password: password.getValue(),
    remember: remember.isChecked(),
  };
}

/** Has one of a server's folders chosen; null when it is called off. */
async function askFolder(
  host: string,
  folders: readonly string[],
  parent: DialogParent,
): Promise<string | null> {
  const which = new Select()
    .ariaLabel("Folder")
    .entries(folders.map((each) => ({ value: each, label: each })))
    .value(folders[0] ?? "");
  const dialog = customDialog({
    parent,
    title: `Connect to ${host}`,
    body: new Box()
      .flexCol()
      .gap(8)
      .w(340)
      .child(new Text(`Which folder of ${host}?`))
      .child(
        folders.length
          ? which
          : new Notice().padX(8).padY(6).child(new Text("It has none for you.").style("inline")),
      )
      .child(
        new Text("It becomes a folder of this computer, for every program.").foreground(
          foregroundColor(0.65),
        ),
      ),
    okLabel: "Connect",
    cancelLabel: "Cancel",
  });
  return (await dialog.result()) && folders.length ? which.getValue() : null;
}

/** Asks for a server's address, as somebody knows it. */
async function askServerAddress(parent: DialogParent): Promise<string | null> {
  for (let typed = ""; ; ) {
    const next = await promptDialog(
      "The other computer's name or address, with a folder if you know one (nas, or smb://nas/photos):",
      { title: "Connect to File Server", okLabel: "Connect", defaultValue: typed, parent },
    );
    if (next === null) return null;
    if (parseServerAddress(next)) return next;
    typed = next;
    await alertDialog("That is no address of a file server.", { parent });
  }
}

/** Connects to `typed`, asking what is needed on the way. The folder it is on
 *  this computer, or null when it was called off or did not work, which the
 *  user was told. `user`: who they were the last time. */
export async function openFileServer(
  typed: string,
  parent: DialogParent,
  user = "",
): Promise<string | null> {
  const servers = fileServersHost();
  let address: ServerAddress | null = parseServerAddress(typed);
  if (!servers || !address) return null;
  const { host } = address;
  let name = address.user || user;
  let login: ServerLogin | null = null;
  try {
    for (;;)
      try {
        if (!address.folder) {
          const folder = await askFolder(
            host,
            await servers.folders(writeServerAddress(address), login),
            parent,
          );
          if (folder === null) return null;
          address = { ...address, folder };
        }
        return await servers.connect(writeServerAddress(address), login);
      } catch (error) {
        if (!isWanted(error)) throw error;
        login = await askLogin(host, name, login !== null, parent);
        if (!login) return null;
        name = login.user;
      }
  } catch (error) {
    await alertDialog(`${said(error)}.`.replace(/([.!?])\.$/, "$1"), {
      title: `Connect to ${host}`,
      parent,
    });
    return null;
  }
}

/** Whether this computer can have a server's folder as one of its own. */
export const connectsServers = (): boolean => fileServersHost() !== null;

/** Asks for a server and connects to it; its folder here, or null. */
export async function connectServer(parent: DialogParent): Promise<string | null> {
  const typed = await askServerAddress(parent);
  return typed === null ? null : openFileServer(typed, parent);
}
