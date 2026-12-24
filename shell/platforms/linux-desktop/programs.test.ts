import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseDesktopEntry,
  type DesktopEntry,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import type { AppManifest } from "../../../sdk/system/apps/internal/app-registry-types.ts";
import {
  entryOfWindow,
  launcherAt,
  programCategory,
  programId,
  readDesktopEntries,
  startLinuxPrograms,
} from "./programs.ts";
import { scopeName } from "../../../sdk/platform/native/linux/scopes.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "yore-programs-"));
  folders.push(made);
  return made;
}
function entryText(fields: Record<string, string>): string {
  return `[Desktop Entry]\nType=Application\n${Object.entries(fields)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("")}`;
}
function entry(id: string, fields: Record<string, string> = {}): DesktopEntry {
  const parsed = parseDesktopEntry(id, entryText({ Name: id, Exec: id, ...fields }));
  if (!parsed) throw new Error("not an entry");
  return parsed;
}
function write(root: string, path: string, text: string) {
  const file = join(root, "applications", path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

test("the first applications folder with an id decides, a hidden one included", () => {
  const user = folder();
  const system = folder();
  write(user, "foot.desktop", entryText({ Name: "My foot", Exec: "foot" }));
  write(system, "foot.desktop", entryText({ Name: "Foot", Exec: "foot" }));
  write(user, "gone.desktop", entryText({ Name: "Gone", Exec: "gone", Hidden: "true" }));
  write(system, "gone.desktop", entryText({ Name: "Gone", Exec: "gone" }));
  write(system, "kde/okular.desktop", entryText({ Name: "Okular", Exec: "okular" }));
  const entries = readDesktopEntries([join(user, "applications"), join(system, "applications")]);
  expect(entries.map(({ id, name }) => [id, name])).toEqual([
    ["foot", "My foot"],
    ["kde-okular", "Okular"],
  ]);
});

test("Yore's programs keep their ids and folders; others go by their categories", () => {
  expect(programId("computer.yore.calc")).toBe("calc");
  expect(programId("org.gnome.Nautilus")).toBe("org.gnome.Nautilus");
  expect(programCategory(entry("a", { "X-Yore-Category": "personal", Categories: "Game;" }))).toBe(
    "personal",
  );
  expect(programCategory(entry("a", { Categories: "GTK;Network;WebBrowser;" }))).toBe("internet");
  expect(programCategory(entry("a"))).toBe("accessories");
});

test("a window is matched to its program by app_id, then by the class the file names", () => {
  const entries = [
    entry("computer.yore.calc"),
    entry("firefox", { StartupWMClass: "firefox-esr" }),
    entry("org.gnome.Nautilus"),
  ];
  expect(entryOfWindow(entries, "computer.yore.calc")?.id).toBe("computer.yore.calc");
  expect(entryOfWindow(entries, "firefox-esr")?.id).toBe("firefox");
  expect(entryOfWindow(entries, "Firefox")?.id).toBe("firefox");
  expect(entryOfWindow(entries, "nautilus")?.id).toBe("org.gnome.Nautilus");
  expect(entryOfWindow(entries, "")).toBeNull();
  expect(entryOfWindow(entries, "xterm")).toBeNull();
});

test("a scope's name escapes what systemd reads as a separator", () => {
  expect(scopeName("my-app", "1234")).toBe("app-yore-my\\x2dapp-1234.scope");
});

test("a program starts in a process of its own, with the file, the display and a token", async () => {
  const data = folder();
  const bin = folder();
  const said = join(bin, "said");
  const program = join(bin, "probe");
  writeFileSync(
    program,
    `#!/bin/sh\nprintf '%s|%s|%s' "$1" "$WAYLAND_DISPLAY" "$XDG_ACTIVATION_TOKEN" > "${said}.part"\nmv "${said}.part" "${said}"\n`,
  );
  chmodSync(program, 0o755);
  write(
    data,
    "computer.yore.probe.desktop",
    entryText({
      Name: "Probe",
      Exec: "probe %f",
      MimeType: "text/plain;inode/directory;x-scheme-handler/https;",
    }),
  );
  const registered = new Map<string, AppManifest>();
  const programs = startLinuxPrograms({
    dataFolders: [data],
    environment: () => ({ PATH: `${bin}:/usr/bin:/bin`, WAYLAND_DISPLAY: "wayland-7" }),
    activationToken: () => "token-1",
    register: (id, manifest) => void registered.set(id, manifest),
    unregister: (id) => void registered.delete(id),
  });
  try {
    const manifest = registered.get("probe");
    expect(manifest).toMatchObject({
      label: "Probe",
      opens: ["folder"],
      openMimes: ["text/plain", "inode/directory"],
      schemes: ["https"],
    });
    const module = await manifest?.module();
    const instance = module?.create?.(null as never);
    await instance?.openFile?.({ path: "/tmp/a file.txt" });
    for (let i = 0; i < 100 && !(await Bun.file(said).exists()); i++) await Bun.sleep(10);
    expect(readFileSync(said, "utf8")).toBe("/tmp/a file.txt|wayland-7|token-1");
  } finally {
    programs.dispose();
  }
  expect(registered.size).toBe(0);
});

test("a file's name reaches the program as it is, on every release of systemd", async () => {
  for (const release of [252, 257]) {
    const data = folder();
    const runtime = folder();
    mkdirSync(join(runtime, "systemd/private"), { recursive: true });
    const said = join(data, "said");
    write(
      data,
      "note.desktop",
      entryText({ Name: "Note", Exec: "note %f", MimeType: "text/plain;" }),
    );
    const script = (name: string, body: string) => {
      writeFileSync(join(data, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(data, name), 0o755);
    };
    script("note", "true");
    script(
      "systemd-run",
      `[ "$1" = --version ] && { echo "systemd ${String(release)} (x)"; exit; }
printf '%s\\n' "$@" > "${said}.new"; mv "${said}.new" "${said}"`,
    );
    const programs = startLinuxPrograms({
      dataFolders: [data],
      environment: () => ({ PATH: `${data}:/usr/bin:/bin`, XDG_RUNTIME_DIR: runtime }),
      activationToken: () => "",
      register() {},
      unregister() {},
    });
    await programs.start("note", { files: ["/tmp/${HOME} $x.txt"] });
    for (let i = 0; i < 200 && !existsSync(said); i++) await Bun.sleep(10);
    const args = readFileSync(said, "utf8").trim().split("\n");
    expect(args.slice(-3)).toEqual(["--", join(data, "note"), "/tmp/${HOME} $x.txt"]);
    // An option it does not know would start nothing.
    expect(args.includes("--expand-environment=no")).toBe(release >= 254);
    programs.dispose();
  }
});

test("the programs of a session are told to end, and are waited for", async () => {
  const data = folder();
  const runtime = folder();
  const said = join(data, "said");
  const script = (name: string, body: string) => {
    writeFileSync(join(data, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(data, name), 0o755);
  };
  write(data, "idle.desktop", entryText({ Name: "Idle", Exec: "idle" }));
  script(
    "idle",
    `trap 'sleep 0.2; echo ended > "${said}"; exit' TERM
echo ready > "${said}.ready"
while :; do sleep 0.05; done`,
  );
  const programs = startLinuxPrograms({
    dataFolders: [data],
    environment: () => ({ PATH: `${data}:/usr/bin:/bin`, XDG_RUNTIME_DIR: runtime }),
    activationToken: () => "",
    register() {},
    unregister() {},
  });
  await programs.start("idle");
  for (let i = 0; i < 200 && !existsSync(`${said}.ready`); i++) await Bun.sleep(10);
  await programs.stopAll(true);
  expect(readFileSync(said, "utf8")).toBe("ended\n");

  // The service manager also knows those that programs started.
  mkdirSync(join(runtime, "systemd/private"), { recursive: true });
  script("systemctl", `echo "$@" > "${said}"`);
  await programs.stopAll(false);
  expect(readFileSync(said, "utf8")).toBe("ended\n");
  await programs.stopAll(true);
  expect(readFileSync(said, "utf8")).toBe("--user stop app-yore-*.scope\n");
  programs.dispose();
});

test("an address goes to the user's own program for its scheme, whichever is asked", async () => {
  const bin = folder();
  const data = folder();
  const config = folder();
  const said = join(folder(), "said");
  const browser = join(bin, "browser");
  writeFileSync(browser, `#!/bin/sh\necho "$*" >> ${said}\n`);
  chmodSync(browser, 0o755);
  for (const name of ["first", "second"])
    write(
      data,
      `${name}.desktop`,
      entryText({ Name: name, Exec: `browser ${name} %u`, MimeType: "x-scheme-handler/https;" }),
    );
  writeFileSync(
    join(config, "mimeapps.list"),
    "[Default Applications]\nx-scheme-handler/https=second.desktop\n",
  );
  const registered = new Map<string, AppManifest>();
  const programs = startLinuxPrograms({
    dataFolders: [data],
    configFolders: [config],
    environment: () => ({ PATH: `${bin}:/usr/bin:/bin` }),
    activationToken: () => "",
    register: (id, manifest) => void registered.set(id, manifest),
    unregister: (id) => void registered.delete(id),
  });
  const heard = async (lines: number) => {
    for (let i = 0; i < 100; i++) {
      if (existsSync(said) && readFileSync(said, "utf8").split("\n").length > lines) break;
      await Bun.sleep(10);
    }
    return readFileSync(said, "utf8");
  };
  try {
    await programs.openAddress("https://example.com/a");
    expect(await heard(1)).toBe("second https://example.com/a\n");
    const instance = (await registered.get("first")?.module())?.create?.(null as never);
    await instance?.openUrl?.("https://example.com/b", null as never);
    expect(await heard(2)).toBe("second https://example.com/a\nsecond https://example.com/b\n");
    let message = "";
    await programs.openAddress("gopher://example.com").catch((error: unknown) => {
      message = String(error);
    });
    expect(message).toContain("No program opens “gopher:”");
  } finally {
    programs.dispose();
  }
});

test("a page opens in the browser before an app of Yore's that only can", () => {
  const data = folder();
  const say = (id: string, keys: Record<string, string>) => {
    write(data, `${id}.desktop`, entryText({ Name: id, Exec: `${id} %u`, ...keys }));
  };
  say("browser", { MimeType: "text/html;" });
  say("computer.yore.champagne", { "X-Yore-MimeType": "text/plain,text/html" });
  const programs = startLinuxPrograms({
    dataFolders: [data],
    environment: () => ({}),
    activationToken: () => "",
    register: () => {},
    unregister: () => {},
  });
  try {
    expect(programs.openers({ name: "a.html", mime: "text/html" })).toEqual([
      "browser",
      "champagne",
    ]);
  } finally {
    programs.dispose();
  }
});

test("a program that is not installed says so", async () => {
  const data = folder();
  write(data, "ghost.desktop", entryText({ Name: "Ghost", Exec: "no-such-program" }));
  const programs = startLinuxPrograms({
    dataFolders: [data],
    environment: () => ({ PATH: "/usr/bin" }),
    activationToken: () => "",
    register() {},
    unregister() {},
  });
  let message = "";
  await programs.start("ghost").catch((error: unknown) => {
    message = String(error);
  });
  programs.dispose();
  expect(message).toContain("“Ghost” is not installed");
});

test("the first program of a kind of its own is found, though its folder came with it", async () => {
  const data = folder();
  const later = join(data, "flatpak/exports/share");
  const came = Promise.withResolvers<string>();
  const programs = startLinuxPrograms({
    dataFolders: [data, later],
    environment: () => ({}),
    activationToken: () => "",
    register: (id) => {
      came.resolve(id);
    },
    unregister() {},
  });
  // A watch on macOS hears nothing of its first moment, which is long on a busy
  // computer: something comes to every folder now and then.
  let turn = 0;
  const stir = setInterval(() => {
    turn += 1;
    for (const each of [data, join(data, "flatpak"), join(data, "flatpak/exports"), later])
      if (existsSync(each)) writeFileSync(join(each, `stirred-${String(turn)}`), "");
  }, 100);
  try {
    // One folder after the other, as an installer makes them.
    mkdirSync(join(data, "flatpak"));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    write(later, "org.example.Hello.desktop", entryText({ Name: "Hello", Exec: "hello" }));
    expect(await came.promise).toBe("org.example.Hello");
  } finally {
    clearInterval(stir);
    programs.dispose();
  }
}, 10_000);

test("a launcher stands for an installed program, and a stranger's for nothing", () => {
  const data = folder();
  const desktop = folder();
  mkdirSync(join(data, "applications/kde"), { recursive: true });
  const text = entryText({ Name: "Paint", Exec: "paint" });
  writeFileSync(join(data, "applications/kde/paint.desktop"), text);
  writeFileSync(join(data, "applications/top.desktop"), text);
  symlinkSync(join(data, "applications/kde/paint.desktop"), join(desktop, "My Paint.desktop"));
  writeFileSync(join(desktop, "top.desktop"), text);
  writeFileSync(join(desktop, "evil.desktop"), entryText({ Name: "Paint", Exec: "rm -rf" }));
  expect(launcherAt(join(desktop, "My Paint.desktop"), [data])).toEqual({
    appId: "kde-paint",
    label: "Paint",
  });
  expect(launcherAt(join(desktop, "top.desktop"), [data])?.appId).toBe("top");
  expect(launcherAt(join(desktop, "evil.desktop"), [data])).toBeNull();
  expect(launcherAt(join(desktop, "gone.desktop"), [data])).toBeNull();
  const link = (url: string, own?: string) => {
    writeFileSync(
      join(desktop, "web.desktop"),
      `[Desktop Entry]\nType=Link\nName=Web\nURL=${url}\n`,
    );
    return launcherAt(join(desktop, "web.desktop"), [data], "", own);
  };
  expect(link("https://example.com")).toEqual({ label: "Web", url: "https://example.com" });
  expect(link("file:///etc/passwd")).toBeNull();
  expect(link("/etc/passwd")).toBeNull();
  // Only Yore's own folder holds shortcuts to its apps.
  expect(link("tips:startup")).toBeNull();
  expect(link("https://yore.computer/#link=tips%3Astartup")).toBeNull();
  expect(link("tips:startup", folder())).toBeNull();
  expect(link("tips:startup", desktop)).toEqual({ label: "Web", url: "tips:startup" });
});
