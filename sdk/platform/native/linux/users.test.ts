import { expect, test } from "bun:test";
import type { DBusConnection } from "./dbus/connection.ts";
import { administratorsIn, computerUsers, passwordProblem, usersOf } from "./users.ts";

test("who is an administrator is whom polkit takes for one", () => {
  const group = "root:x:0:\nwheel:x:998:ada,grace\nsudo:x:27:alan\nwheelers:x:5:eve\n";
  expect(administratorsIn(group, false)).toEqual(["ada", "grace"]);
  expect(administratorsIn(group, true)).toEqual(["alan"]);
  expect(administratorsIn("wheel:x:998:\n", false)).toEqual([]);
});

test("whoever looks is logged in, even where nothing lists them", () => {
  const people = [
    { name: "ada", label: "Ada", uid: 1000 },
    { name: "grace", label: "Grace", uid: 1001 },
    { name: "alan", label: "Alan", uid: 1002 },
  ];
  const users = usersOf(people, {
    you: 1000,
    loggedIn: new Set([1001]),
    administrators: ["ada"],
    pictureOf: () => null,
  });
  expect(users.map(({ isYou, isLoggedIn }) => [isYou, isLoggedIn])).toEqual([
    [true, true],
    [false, true],
    [false, false],
  ]);
});

test("what passwd says is told as a sentence", () => {
  expect(
    passwordProblem("New password: BAD PASSWORD: The password is shorter than 8 characters\n"),
  ).toBe("Choose a different password: The password is shorter than 8 characters.");
  expect(passwordProblem("You must choose a longer password")).toBe("Choose a longer password.");
  expect(passwordProblem("passwd: Authentication token manipulation error")).toContain(
    "wasn’t changed",
  );
});

const text = (input: string | Uint8Array) =>
  typeof input === "string" ? input : new TextDecoder().decode(input);

test("a password is never in a command line, and a closed question is no error", async () => {
  const asked: { args: readonly string[]; input: string; typed: unknown }[] = [];
  let answer = { status: 0, out: "", errors: "" };
  const users = computerUsers({
    open: () => Promise.reject<DBusConnection>(new Error("no bus")),
    programs: "/usr/lib/yore",
    run(_command, args, input) {
      asked.push({ args, input: input === undefined ? "" : text(input), typed: input });
      return Promise.resolve(answer);
    },
  });
  const ada = { name: "ada", label: "Ada", password: "geheim", isAdministrator: false };
  expect(await users.add(ada)).toBe(true);
  expect(asked[0]?.args.slice(1)).toEqual(["/usr/lib/yore/yore-users", "add", "ada", "no", "Ada"]);
  expect(asked[0]?.input).toBe("geheim\n");
  // Nor does what was handed over stay in memory.
  expect(asked[0]?.typed).toEqual(new Uint8Array(7));

  answer = { status: 0, out: "12 3400 /home/ada b\n", errors: "" };
  expect(await users.filesOf("ada")).toEqual({ files: 12, bytes: 3400, folder: "/home/ada b" });
  answer = { status: 0, out: "/home/ada.removed\n", errors: "" };
  expect(await users.remove("ada", false)).toEqual({ keptIn: "/home/ada.removed" });
  expect(asked.at(-1)?.args.slice(-3)).toEqual(["remove", "ada", "keep"]);

  answer = {
    status: 126,
    out: "",
    errors: "Error executing command as another user: Request dismissed",
  };
  expect(await users.remove("ada", true)).toBeNull();
  answer = {
    status: 127,
    out: "",
    errors: "Error executing command as another user: Not authorized",
  };
  expect(await users.setAdministrator("ada", true)).toBe(false);
  answer = { status: 3, out: "", errors: "ada is logged in, and has to log off first." };
  expect(users.remove("ada", true)).rejects.toThrow("log off first");
});
