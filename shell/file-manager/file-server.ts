// Opening a folder of a file server: its address, which of its folders, and a
// name and password where it wants one. What is typed goes to the service that
// connects (sdk/platform/file-servers.ts), and is dropped here.
import type { ListKey } from "../../sdk/gui/lists.ts";
import {
  Box,
  Checkbox,
  Icon,
  Input,
  ListView,
  Notice,
  Select,
  Text,
  dangerColor,
  foregroundColor,
} from "../../sdk/gui/toolkit.ts";
import {
  fileServersHost,
  parseServerAddress,
  SERVER_KINDS,
  UNKNOWN_SERVER,
  writeServerAddress,
  type FileServer,
  type ServerAddress,
  type ServerLogin,
} from "../../sdk/platform/file-servers.ts";
import { errorText, YoreError } from "../../sdk/std/errors.ts";
import {
  alertDialog,
  confirmDialog,
  customDialog,
  progressDialog,
  type DialogParent,
} from "../../sdk/system/dialog.ts";
import { stat } from "../../sdk/system/files.ts";
import { orGivenUp, reachFolder } from "./reach-folder.ts";

const isWanted = (error: unknown) => error instanceof YoreError && error.code === "EACCES";
/** What a failure says, with a full stop. */
const sentence = (error: unknown) => `${errorText(error)}.`.replace(/([.!?])\.$/, "$1");

/** Asks who to be on a server; null when it is called off. */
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
        .child(new Text(`Log in to ${host}`)),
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
  if (refused) body.child(new Text("Wrong name or password. Try again.").foreground(dangerColor()));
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

/** Whether the server that says it is `host` is the right one. */
const askTrust = (host: string, fingerprint: string, parent: DialogParent): Promise<boolean> =>
  confirmDialog(
    `Is this the key of ${host}?\n\n${fingerprint}\n\nAsk whoever runs the server. A wrong key means it is not the right one.`,
    { title: `Connect to ${host}`, okLabel: "Connect", parent },
  );

/** Has one of a server's folders chosen; null when it is called off. */
async function askFolder(
  host: string,
  folders: readonly string[],
  parent: DialogParent,
): Promise<string | null> {
  const which = new Select()
    .ariaLabel("Folder")
    .entries(folders.map((each, i) => ({ value: String(i), label: each || "All of it" })))
    .value("0");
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
          : new Notice().padX(8).padY(6).child(new Text("No shared folders").style("inline")),
      ),
    okLabel: "Connect",
    cancelLabel: "Cancel",
  });
  if (!(await dialog.result())) return null;
  return folders[Number(which.getValue())] ?? null;
}

/** Asks for a server: one of those that are found, or an address. */
async function askServerAddress(parent: DialogParent): Promise<string | null> {
  const servers = fileServersHost();
  if (!servers) return null;
  const list = new ListView<string>().ariaLabel("File servers").h(132).bordered(true);
  const none = new Text("Looking…").foreground(foregroundColor(0.65)).p(8);
  const address = new Input().ariaLabel("Address").placeholder("nas, or sftp://ada@nas/home/ada");
  const dialog = customDialog({
    parent,
    title: "Connect to File Server",
    body: new Box()
      .flexCol()
      .gap(8)
      .w(400)
      .child(new Box().relative().child(list).child(none.absolute().top(0).left(0)))
      .child(address),
    okLabel: "Connect",
    cancelLabel: "Cancel",
    primaryEnabled: false,
    initialFocus: address,
  });
  const check = () => {
    dialog.setPrimaryEnabled(parseServerAddress(address.getValue()) !== null);
  };
  const pick = (id: ListKey) => {
    address.value(String(id));
    list.value(id);
    check();
  };
  address.onInput(() => {
    list.value(null);
    check();
  });
  list.onChange(pick).onItemDoubleClick((id) => {
    pick(id);
    dialog.accept();
  });
  const stop = servers.look((found) => {
    none.visible(!found.length);
    list.rows(
      found.map(({ name, kind, address: id }) => ({
        id,
        label: name,
        detail: SERVER_KINDS[kind].word,
        leading: new Icon("px-server"),
      })),
    );
  });
  try {
    return (await dialog.result()) ? address.getValue() : null;
  } finally {
    stop();
  }
}

/** Connects to `typed`, asking what is needed on the way. The folder it is on
 *  this computer, or null when it was called off or did not work, which the
 *  user was told. `known`: it was connected before. */
export async function openFileServer(
  typed: string,
  parent: DialogParent,
  known: Pick<FileServer, "user"> | null = null,
): Promise<string | null> {
  const servers = fileServersHost();
  let address: ServerAddress | null = parseServerAddress(typed);
  if (!servers || !address) return null;
  const { host } = address;
  let isChosen = known !== null || address.folder !== "";
  let name = address.user || (known?.user ?? "");
  let login: ServerLogin | null = address.user
    ? { user: address.user, password: "", remember: false }
    : null;
  let wasAsked = false;
  let trust = "";
  const connecting = (onCancel: () => void) => {
    const shown = progressDialog({ title: `Connect to ${host}`, message: "Connecting…" }, onCancel);
    return () => {
      shown.close();
    };
  };
  try {
    for (;;)
      try {
        if (!isChosen) {
          const folders = await orGivenUp(
            servers.folders(writeServerAddress(address), login),
            connecting,
          );
          if (!folders) return null;
          const folder = await askFolder(host, folders.answer, parent);
          if (folder === null) return null;
          address = { ...address, folder };
          isChosen = true;
        }
        const id = writeServerAddress(address);
        const connected = servers.connect(id, login);
        const path = await orGivenUp(connected, connecting);
        if (path) return path.answer;
        // It is not wanted any more, should it still come.
        connected
          .then(() => servers.disconnect(id))
          .catch((error: unknown) => {
            console.warn("[places] a server that was given up:", errorText(error));
          });
        return null;
      } catch (error) {
        if (error instanceof YoreError && error.code === UNKNOWN_SERVER) {
          if (trust)
            throw new YoreError(
              `${host} answered with another key this time. Try again`,
              "EPROTO",
              { cause: error },
            );
          if (!(await askTrust(host, error.message, parent))) return null;
          trust = error.message;
          login = { ...(login ?? { user: name, password: "", remember: false }), trust };
          continue;
        }
        if (!isWanted(error)) throw error;
        // It would be sent for all to read, so none is asked for.
        if (address.kind === "dav")
          throw new YoreError(
            `Others could read your password on this connection. Use an https address for ${host}`,
            "EPROTO",
            { cause: error },
          );
        const typed = await askLogin(host, name, wasAsked, parent);
        if (!typed) return null;
        wasAsked = true;
        name = typed.user;
        login = { ...typed, ...(trust ? { trust } : {}) };
      }
  } catch (error) {
    await alertDialog(sentence(error), {
      title: `Connect to ${host}`,
      parent,
    });
    return null;
  }
}

/** Opens what is plugged in; its folder here, or null when it did not let us. */
export async function openFileDevice(
  { id, label }: Pick<FileServer, "id" | "label">,
  parent: DialogParent,
): Promise<string | null> {
  try {
    return (await fileServersHost()?.connect(id, null)) ?? null;
  } catch (error) {
    await alertDialog(sentence(error), { title: label, parent });
    return null;
  }
}

/** How long a menu waits for the folder it is about. */
const ANSWER_MS = 4000;

/** What is at `path`, or null when it does not say in time. */
export async function statInTime(path: string): ReturnType<typeof stat> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, ANSWER_MS);
  });
  try {
    return await Promise.race([stat(path).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a server says that is there, and does not let us in. */
const REFUSED: ReadonlySet<unknown> = new Set(["EACCES", "EPERM"]);

/** Whether the folder that a server is here answers, however late. While it does
 *  not, the user is told, and may give it up. It is given up when `closed`
 *  aborts. */
export function reachFileServer(
  { label, path }: Pick<FileServer, "label"> & { readonly path: string },
  parent: DialogParent,
  closed: AbortSignal,
): Promise<boolean> {
  const answers = () =>
    stat(path).then(
      (entry) => entry !== null,
      // (That it is refused is said where the folder is shown.)
      (error: unknown) => REFUSED.has((error as { code?: unknown } | null)?.code),
    );
  return reachFolder(answers, {
    closed,
    opening(onCancel) {
      const shown = progressDialog(
        { title: "Open Folder", message: `Opening “${label}”…` },
        onCancel,
      );
      return () => {
        shown.close();
      };
    },
    away: (signal) =>
      confirmDialog(`“${label}” isn’t responding.`, {
        title: "Can’t Open Folder",
        okLabel: "Try Again",
        parent,
        signal,
      }),
  });
}

/** Whether this computer can have a server's folder as one of its own. */
export const connectsServers = (): boolean => fileServersHost() !== null;

/** Asks for a server and connects to it; its folder here, or null. */
export async function connectServer(parent: DialogParent): Promise<string | null> {
  const typed = await askServerAddress(parent);
  return typed === null ? null : openFileServer(typed, parent);
}
