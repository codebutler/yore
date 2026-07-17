import { describe, expect, test } from "bun:test";
import {
  parseDesktopEntry,
  execToCommand,
  collectApplications,
  menuCategoryFor,
  groupApplications,
} from "./desktop-entries.ts";

const MAHJONGG = `[Desktop Entry]
Name=Mahjongg
Comment=Disassemble a pile of tiles by removing matching pairs
# translated names follow
Name[fr]=Mahjongg-fr
Exec=gnome-mahjongg
Icon=gnome-mahjongg
Terminal=false
Type=Application
Categories=GNOME;GTK;Game;LogicGame;
`;

describe("parseDesktopEntry", () => {
  test("reads the Desktop Entry group, plain keys only", () => {
    const e = parseDesktopEntry(MAHJONGG);
    expect(e.name).toBe("Mahjongg"); // Name[fr] ignored
    expect(e.exec).toBe("gnome-mahjongg");
    expect(e.icon).toBe("gnome-mahjongg");
    expect(e.type).toBe("Application");
    expect(e.noDisplay).toBe(false);
    expect(e.terminal).toBe(false);
    expect(e.categories).toEqual(["GNOME", "GTK", "Game", "LogicGame"]);
  });

  test("ignores keys outside [Desktop Entry]", () => {
    const e = parseDesktopEntry(
      "[Desktop Action new]\nName=Other\n[Desktop Entry]\nName=Real\nType=Application\n",
    );
    expect(e.name).toBe("Real");
  });
});

describe("execToCommand", () => {
  test("strips field codes", () => {
    expect(execToCommand("gcalctool %U")).toBe("gcalctool");
    expect(execToCommand("app --file %f --icon %i")).toBe("app --file --icon");
    expect(execToCommand("plain-app")).toBe("plain-app");
  });
  test("unescapes literal percent", () => {
    expect(execToCommand("app --pct=100%%")).toBe("app --pct=100%");
  });
});

describe("collectApplications", () => {
  const files = [
    { file: "gnome-mahjongg.desktop", text: MAHJONGG },
    {
      file: "hidden.desktop",
      text: "[Desktop Entry]\nType=Application\nName=Hidden\nExec=h\nNoDisplay=true\n",
    },
    {
      file: "tui.desktop",
      text: "[Desktop Entry]\nType=Application\nName=Tui\nExec=t\nTerminal=true\n",
    },
    { file: "link.desktop", text: "[Desktop Entry]\nType=Link\nName=Link\nURL=http://x\n" },
    {
      file: "gcalctool.desktop",
      text: "[Desktop Entry]\nType=Application\nName=Calculator\nExec=gcalctool %U\nIcon=accessories-calculator\n",
    },
  ];

  test("keeps launchable apps, drops NoDisplay/Terminal/non-Application, sorts by name", () => {
    const apps = collectApplications(files);
    expect(apps.map((a) => a.name)).toEqual(["Calculator", "Mahjongg"]);
    expect(apps[0].cmd).toBe("gcalctool");
    expect(apps[1].cmd).toBe("gnome-mahjongg");
  });

  test("stamps each app's menu category", () => {
    const apps = collectApplications(files);
    expect(apps.find((a) => a.name === "Mahjongg")?.category).toBe("Games");
    expect(apps.find((a) => a.name === "Calculator")?.category).toBe("Other"); // no Categories=
  });
});

describe("menuCategoryFor", () => {
  test("maps main categories to classic menu folders", () => {
    expect(menuCategoryFor(["GNOME", "GTK", "Game", "LogicGame"])).toBe("Games");
    expect(menuCategoryFor(["Utility", "Calculator"])).toBe("Accessories");
    expect(menuCategoryFor(["AudioVideo", "Player"])).toBe("Sound & Video");
    expect(menuCategoryFor(["Network", "WebBrowser"])).toBe("Internet");
    expect(menuCategoryFor(["Development", "IDE"])).toBe("Programming");
    expect(menuCategoryFor(["System", "Monitor"])).toBe("System Tools");
  });
  test("spec order wins over the entry's own order", () => {
    // Utility listed first, but Game outranks it in the folder table.
    expect(menuCategoryFor(["Utility", "Game"])).toBe("Games");
  });
  test("no main category → Other", () => {
    expect(menuCategoryFor([])).toBe("Other");
    expect(menuCategoryFor(["GTK", "GNOME"])).toBe("Other");
  });
});

describe("groupApplications", () => {
  test("groups into menu-ordered folders, Other last", () => {
    const mk = (name: string, category: string) => ({
      name,
      comment: "",
      icon: "",
      cmd: name,
      file: "",
      category,
    });
    const groups = groupApplications([
      mk("stray", "Other"),
      mk("gimp", "Graphics"),
      mk("mahjongg", "Games"),
      mk("mines", "Games"),
    ]);
    expect(groups.map((g) => g.category)).toEqual(["Games", "Graphics", "Other"]);
    expect(groups[0].apps.map((a) => a.name)).toEqual(["mahjongg", "mines"]);
  });
});
