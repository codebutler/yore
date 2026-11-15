import { expect, test } from "bun:test";
import { app, launchUrl, onExport, onVerb, openFile } from "./program.ts";
import { abandonAsks, ask, makeProgram, noteLaunchUrl } from "./program/internal/program.ts";

test("openFile routes to the caller's document host and refuses unsupported programs", () => {
  const opened: string[] = [];
  const program = makeProgram({
    title: "Documents",
    path: "",
    end() {},
    openFile: (path) => opened.push(path),
  });
  openFile(program, "/Home/Documents/A.note");
  expect(opened).toEqual(["/Home/Documents/A.note"]);
  expect(() => {
    openFile(program, "relative.note");
  }).toThrow("absolute");
  const script = makeProgram({ title: "Script", path: "", end() {} });
  expect(() => {
    openFile(script, "/Home/Documents/A.note");
  }).toThrow("no document form");
});

test("app identifies an installed app without claiming ownership for an IDE run", () => {
  const installed = makeProgram({ title: "Tasks", path: "/Apps/Personal", app: "tasks", end() {} });
  const preview = makeProgram({ title: "Tasks", path: "/Home/Documents/Wrench", end() {} });
  expect(app(installed)).toBe("tasks");
  expect(app(preview)).toBeNull();
});

test("a verb or export is asked of its handler and answered once; unanswered asks are abandoned", async () => {
  const program = makeProgram({ title: "Verbs", path: "", end() {} });
  const life = new AbortController();
  onVerb(
    program,
    "count",
    (req) => {
      req.answer((req.args as { n: number }).n + 1);
    },
    {
      signal: life.signal,
    },
  );
  onExport(program, "txt", (req) => {
    if (typeof req.value !== "string") throw new TypeError("Expected exported text");
    req.answer(`${req.value}!`);
    req.answer("ignored");
  });
  expect(await ask(program, "verb", "count", { n: 41 }).answer).toBe(42);
  expect(await ask(program, "export", "txt", "doc").answer).toBe("doc!");
  {
    expect(ask(program, "verb", "missing", null).answer).rejects.toMatchObject({
      code: "NOT_ANSWERED",
    });
    await Promise.resolve();
  }
  // A handler that never answers: the embedder gives up on the ask.
  onVerb(program, "silent", () => {});
  const silent = ask(program, "verb", "silent", null).answer;
  abandonAsks(program, () => new Error("did not answer"));
  {
    expect(silent).rejects.toThrow("did not answer");
    await Promise.resolve();
  }
  // A handler fails the request, or the embedder gives up on one ask.
  onVerb(program, "refuse", (req) => {
    req.fail("not today");
  });
  {
    expect(ask(program, "verb", "refuse", null).answer).rejects.toThrow("not today");
    await Promise.resolve();
  }
  const one = ask(program, "verb", "silent", null);
  one.abandon(new Error("its block failed"));
  {
    expect(one.answer).rejects.toThrow("its block failed");
    await Promise.resolve();
  }
  // A handler ends with its caller.
  life.abort();
  {
    expect(ask(program, "verb", "count", { n: 1 }).answer).rejects.toMatchObject({
      code: "NOT_ANSWERED",
    });
    await Promise.resolve();
  }
});

test("launchUrl is the URL the program was launched with", () => {
  const program = makeProgram({ title: "Shared", path: "", end() {} });
  expect(launchUrl(program)).toBeNull();
  noteLaunchUrl(program, "board:join?s=abc");
  expect(launchUrl(program)).toBe("board:join?s=abc");
  // Kept from the launch: a later URL does not replace it.
  noteLaunchUrl(program, "board:open?id=7");
  expect(launchUrl(program)).toBe("board:join?s=abc");
});
