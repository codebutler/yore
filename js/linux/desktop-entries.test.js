import { describe, expect, test } from "bun:test";
import { parseDesktopEntry, execToCommand, collectApplications } from "./desktop-entries.js";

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
});
