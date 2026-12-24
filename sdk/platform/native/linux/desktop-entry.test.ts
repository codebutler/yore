import { expect, test } from "bun:test";
import {
  desktopEntryText,
  launchCommands,
  localeKeys,
  parseDesktopEntry,
  shownIn,
} from "./desktop-entry.ts";

const FIREFOX = `# comment
[Desktop Entry]
Version=1.0
Name=Firefox
Name[de]=Feuerfuchs
Name[pt_BR]=Raposa
Exec=/usr/lib/firefox/firefox %u
Icon=firefox
Terminal=false
Type=Application
MimeType=text/html;x-scheme-handler/http;
Categories=Network;WebBrowser;
X-Yore-Icon=px-globe

[Desktop Action new-window]
Name=New Window
Exec=/usr/lib/firefox/firefox --new-window %u
`;

function parsed(text: string, locale?: string) {
  const entry = parseDesktopEntry("app", text, locale);
  if (!entry) throw new Error("not an application");
  return entry;
}
const app = (exec: string) => parsed(`[Desktop Entry]\nType=Application\nName=A\nExec=${exec}\n`);

test("an application's entry is read, and its actions' keys are not its own", () => {
  const entry = parsed(FIREFOX);
  expect(entry.name).toBe("Firefox");
  expect(entry.exec).toBe("/usr/lib/firefox/firefox %u");
  expect(entry.mimeTypes).toEqual(["text/html", "x-scheme-handler/http"]);
  expect(entry.extra).toEqual({ "X-Yore-Icon": "px-globe" });
});

test("the name is the locale's, then its language's, then the plain one", () => {
  expect(parsed(FIREFOX, "de_DE.UTF-8").name).toBe("Feuerfuchs");
  expect(parsed(FIREFOX, "pt_BR.UTF-8").name).toBe("Raposa");
  expect(parsed(FIREFOX, "pt_PT").name).toBe("Firefox");
  expect(parsed(FIREFOX, "C").name).toBe("Firefox");
  expect(localeKeys("sr_RS.UTF-8@latin")).toEqual(["sr_RS@latin", "sr_RS", "sr@latin", "sr"]);
});

test("a link, a deleted entry and one with no command are no applications", () => {
  expect(parseDesktopEntry("a", "[Desktop Entry]\nType=Link\nName=A\nExec=a\n")).toBeNull();
  expect(
    parseDesktopEntry("a", "[Desktop Entry]\nType=Application\nName=A\nExec=a\nHidden=true\n"),
  ).toBeNull();
  expect(parseDesktopEntry("a", "[Desktop Entry]\nType=Application\nName=A\n")).toBeNull();
});

test("menus follow NoDisplay, OnlyShowIn and NotShowIn", () => {
  const with1 = (line: string) =>
    parsed(`[Desktop Entry]\nType=Application\nName=A\nExec=a\n${line}\n`);
  expect(shownIn(with1(""), ["Yore"])).toBe(true);
  expect(shownIn(with1("NoDisplay=true"), ["Yore"])).toBe(false);
  expect(shownIn(with1("OnlyShowIn=GNOME;"), ["Yore"])).toBe(false);
  expect(shownIn(with1("OnlyShowIn=GNOME;Yore;"), ["Yore"])).toBe(true);
  expect(shownIn(with1("NotShowIn=Yore;"), ["Yore"])).toBe(false);
});

test("field codes take what is opened, and leave nothing behind without it", () => {
  expect(launchCommands(app("a --x %u"))).toEqual([["a", "--x"]]);
  expect(launchCommands(app("a %U"), { files: ["/t/b c.txt"], urls: ["https://x.y/"] })).toEqual([
    ["a", "file:///t/b%20c.txt", "https://x.y/"],
  ]);
  expect(launchCommands(app("a %F -- 100%%"), { files: ["/1", "/2"] })).toEqual([
    ["a", "/1", "/2", "--", "100%"],
  ]);
});

test("a program that takes one file is started once for each", () => {
  expect(launchCommands(app("a %f"), { files: ["/1", "/2"] })).toEqual([
    ["a", "/1"],
    ["a", "/2"],
  ]);
});

test("a quoted argument is one argument, and never a shell's", () => {
  expect(launchCommands(app('"/opt/My App/run" "a \\\\"b\\\\" $HOME;rm" %f'))).toEqual([
    ["/opt/My App/run", 'a "b" $HOME;rm'],
  ]);
  expect(launchCommands(app('"/opt/open'))).toEqual([]);
});

test("a written entry reads back as what was written", () => {
  const text = desktopEntryText({
    name: "Calc",
    comment: "Adds; subtracts\nand more",
    exec: ["/usr/bin/yore-calc", "with space", "50%", "%U"],
    icon: "computer.yore.calc",
    categories: ["Utility"],
    keywords: ["a;b", "sum"],
    startupWmClass: "computer.yore.calc",
    extra: { "X-Yore-Icon": "px-calculator" },
  });
  const entry = parsed(text);
  expect(entry.comment).toBe("Adds; subtracts\nand more");
  expect(entry.keywords).toEqual(["a;b", "sum"]);
  expect(entry.extra).toEqual({ "X-Yore-Icon": "px-calculator" });
  expect(launchCommands(entry, { files: ["/f"] })).toEqual([
    ["/usr/bin/yore-calc", "with space", "50%", "file:///f"],
  ]);
});

test("a Flatpak's files are given between the marks it forwards files by", () => {
  const entry = parsed(
    "[Desktop Entry]\nType=Application\nName=Editor\nExec=/usr/bin/flatpak run --branch=stable --command=editor --file-forwarding org.example.Editor @@u %U @@\n",
  );
  const run = ["/usr/bin/flatpak", "run", "--branch=stable", "--command=editor"];
  const rest = ["--file-forwarding", "org.example.Editor", "@@u"];
  expect(launchCommands(entry)).toEqual([[...run, ...rest, "@@"]]);
  expect(launchCommands(entry, { files: ["/a b"] })).toEqual([
    [...run, ...rest, "file:///a%20b", "@@"],
  ]);
});
