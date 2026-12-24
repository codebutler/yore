// What a document window writes last: its sharing ends first, so that what the
// others changed until then is in the file too, in a close and in a quit.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { setWindowDocumentEdited } from "../../windows/internal/window-policy-state.ts";
import { noteChange, noteChangesSaved, noteTyping } from "./unsaved-changes.ts";
import {
  askForSave,
  awaitsAnswer,
  endDocumentSharing,
  hasEndedSharing,
  hasFailedSave,
  isUnaskedSave,
  lastSave,
  mayBeUnsaved,
  noteFailedSave,
  noteLastSaved,
  noteSave,
  noteSaving,
  pathInTime,
  saveForQuit,
  takeSharingEnd,
} from "./last-save.ts";

const quieten = () => spyOn(console, "error").mockImplementation(() => {});
let quiet: ReturnType<typeof quieten>;
beforeEach(() => {
  quiet = quieten();
});
afterEach(() => {
  quiet.mockRestore();
});

function sharedDocument(name: string) {
  const win = new Window({ frame: { name } });
  const order: string[] = [];
  const document = { text: "mine", sharing: true, file: "" };
  return {
    win,
    order,
    document,
    cfg: {
      stopSharing: async () => {
        if (!document.sharing) return;
        await Promise.resolve();
        // The last thing somebody else typed.
        document.text += " and yours";
        document.sharing = false;
        order.push("left");
      },
      save: async () => {
        const text = document.text;
        order.push(`wrote ${text}`);
        await Promise.resolve();
        document.file = text;
      },
    },
  };
}

test("a closing window leaves its session, then writes what is in it", async () => {
  const { win, cfg, order, document } = sharedDocument("shared");
  await lastSave(win, cfg);
  expect(order).toEqual(["left", "wrote mine and yours"]);
  expect(document.file).toBe("mine and yours");
});

test("a session that cannot be left does not keep the window from its last save", async () => {
  const { win, cfg, order } = sharedDocument("stuck");
  await lastSave(win, { ...cfg, stopSharing: () => Promise.reject(new Error("no network")) });
  expect(order).toEqual(["wrote mine"]);
});

test("the last save rejects when it failed, handed on or only reported", async () => {
  const win = new Window({ frame: { name: "failing" } });
  const full = new Error("no space");
  expect(await lastSave(win, { save: () => Promise.reject(full) }).catch((e: unknown) => e)).toBe(
    full,
  );
  noteFailedSave(win, full);
  expect(await lastSave(win, { save: () => undefined }).catch((e: unknown) => e)).toBe(full);
  noteSave(win);
  await lastSave(win, { save: () => undefined });
});

test("a last save that failed knows whether the sharing ended with it", async () => {
  const full = new Error("no space");
  const failing = async (stopSharing: () => Promise<unknown> | undefined) => {
    const win = new Window({ frame: { name: "failing" } });
    let duringSave = false;
    await lastSave(win, {
      stopSharing,
      save: () => {
        duringSave = hasEndedSharing(win);
        return Promise.reject(full);
      },
    }).catch(() => {});
    // An app that reports its failed save itself does so during it.
    expect(duringSave).toBe(hasEndedSharing(win));
    return win;
  };
  const left = await failing(() => Promise.resolve());
  expect(hasEndedSharing(left)).toBe(true);
  // Saved after all: what comes later is not about that session.
  noteSave(left);
  expect(hasEndedSharing(left)).toBe(false);
  // Nothing was shared, or the session could not be left.
  expect(hasEndedSharing(await failing(() => undefined))).toBe(false);
  expect(hasEndedSharing(await failing(() => Promise.resolve(false)))).toBe(false);
  expect(hasEndedSharing(await failing(() => Promise.reject(new Error("no network"))))).toBe(false);

  const { win, cfg } = sharedDocument("saved");
  await lastSave(win, cfg);
  expect(hasEndedSharing(win)).toBe(false);
});

test("a session that is never left holds the window only so long", async () => {
  const { win, cfg, order, document } = sharedDocument("never left");
  let asked = 0;
  const stuck = {
    ...cfg,
    isSharing: () => document.sharing,
    stopSharing: () => {
      asked++;
      return new Promise<never>(() => {});
    },
  };
  let left = 0;
  const options = { limits: { leave: 5, save: 1000 }, onLeft: () => left++ };
  const full = new Error("no space");
  const refusing = { ...stuck, save: () => Promise.reject(full) };
  expect(await failureOf(lastSave(win, refusing, options))).toBe(full);
  // The others get nothing more.
  expect([left, hasEndedSharing(win)]).toEqual([1, true]);
  // It is not waited for again.
  await lastSave(win, stuck, { limits: { leave: 60_000, save: 1000 } });
  expect([asked, order]).toEqual([1, ["wrote mine"]]);
});

test("a save that never ends fails, and is not waited for again until it has ended", async () => {
  const win = new Window({ frame: { name: "never saved" } });
  const disk = Promise.withResolvers<undefined>();
  let saves = 0;
  const cfg = {
    save: () => {
      saves++;
      return disk.promise;
    },
  };
  const late = await failureOf(lastSave(win, cfg, { limits: { leave: 5, save: 5 } }));
  expect(late).toMatchObject({ code: "ETIMEDOUT" });
  const patient = { limits: { leave: 5, save: 60_000 } };
  expect(await failureOf(lastSave(win, cfg, patient))).toBe(late);
  expect(saves).toBe(1);
  disk.resolve(undefined);
  await disk.promise;
  await lastSave(win, cfg, patient);
  expect(saves).toBe(2);
});

test("a save has all its time once the user has answered", async () => {
  const win = new Window({ frame: { name: "asking" } });
  const answer = Promise.withResolvers<string>();
  const saving = lastSave(
    win,
    {
      save: async () => {
        await askForSave(win, () => answer.promise);
        await new Promise((resolve) => setTimeout(resolve, 100));
      },
    },
    { limits: { leave: 5, save: 300 } },
  );
  // Right before the time would be up for a save that asks nothing.
  setTimeout(() => {
    answer.resolve("mine");
  }, 280);
  expect(await failureOf(saving)).toBeNull();
});

test("the user is told once that the sharing ended, also when a save failed before", async () => {
  const { win, cfg, document } = sharedDocument("failed before");
  const full = new Error("no space");
  noteFailedSave(win, full);
  expect(takeSharingEnd(win)).toBe(false);
  const refusing = {
    save: () => Promise.reject(full),
    stopSharing: () => (document.sharing ? cfg.stopSharing() : undefined),
  };
  await failureOf(lastSave(win, refusing));
  expect(noteFailedSave(win, full)).toBe(false);
  expect([takeSharingEnd(win), takeSharingEnd(win)]).toEqual([true, false]);
  // It is not shared any more: the next failure has nothing to add.
  await failureOf(lastSave(win, refusing));
  expect(takeSharingEnd(win)).toBe(false);
  // Shared once more, it ends once more.
  document.sharing = true;
  await failureOf(lastSave(win, refusing));
  expect(takeSharingEnd(win)).toBe(true);
});

test("a quit takes what each window holds at once, then what came in until the session ended", async () => {
  const { win, cfg, order, document } = sharedDocument("quitting");
  const saving = saveForQuit([win], cfg);
  // A forced quit takes the windows away as soon as this returns.
  expect(order).toEqual(["wrote mine"]);
  await saving;
  expect(order).toEqual(["wrote mine", "left", "wrote mine and yours"]);
  expect(document.file).toBe("mine and yours");
});

test("a quit writes nothing for a window that closed", async () => {
  const { win, cfg, order } = sharedDocument("closed");
  spyOn(win, "isClosed").mockReturnValue(true);
  await saveForQuit([win], cfg);
  expect(order).toEqual([]);
});

test("a quit saves every window and says that one could not be saved", async () => {
  const good = sharedDocument("good");
  const bad = new Window({ frame: { name: "bad" } });
  const full = new Error("no space");
  const failure = await saveForQuit([bad, good.win], {
    save: (win) => (win === bad ? Promise.reject(full) : good.cfg.save()),
  }).catch((error: unknown) => error);
  expect(failure).toBe(full);
  expect(good.document.file).toBe("mine");
});

test("a quit says of each window how its last save ended, by name", async () => {
  const good = new Window({ frame: { name: "good" } }).label("Good");
  const bad = new Window({ frame: { name: "bad" } }).label("Bad");
  const slow = new Window({ frame: { name: "slow" } }).label("Slow");
  const code = (win: Window) => (win === bad ? "ENOSPC" : "ETIMEDOUT");
  const heard: string[] = [];
  await failureOf(
    saveForQuit(
      [good, bad, slow],
      {
        save: (win) =>
          win === good
            ? Promise.resolve()
            : Promise.reject(Object.assign(new Error("no"), { code: code(win) })),
      },
      (_win, name, outcome) => heard.push(`${name}: ${outcome}`),
    ),
  );
  expect(heard.sort()).toEqual(["Bad: failed", "Good: saved", "Slow: late"]);
});

test("only a window that was edited and has not made its last save may be unsaved", () => {
  const win = new Window({ frame: { name: "cut off" } });
  expect(mayBeUnsaved(win)).toBe(false);
  setWindowDocumentEdited(win, true);
  expect(mayBeUnsaved(win)).toBe(true);
  // Saved, and nothing changed since.
  noteChangesSaved(win, noteChange(win));
  expect(mayBeUnsaved(win)).toBe(false);
  // Edited on while the next save was made.
  const saving = noteChange(win);
  noteChange(win);
  noteChangesSaved(win, saving);
  expect(mayBeUnsaved(win)).toBe(true);
  expect(noteLastSaved(win)).toBe(true);
  expect(mayBeUnsaved(win)).toBe(false);
  expect(noteLastSaved(win)).toBe(false);
});

test("text that is being typed is in no save, also in a window that was not edited", () => {
  const win = new Window({ frame: { name: "typing" } });
  noteTyping(win, true);
  expect(mayBeUnsaved(win)).toBe(true);
  // A save that ends meanwhile does not have it.
  noteChangesSaved(win, noteChange(win));
  expect(mayBeUnsaved(win)).toBe(true);
  noteTyping(win, false);
  expect(mayBeUnsaved(win)).toBe(false);
  // Left with nothing changed.
  const other = new Window({ frame: { name: "looked at" } });
  noteTyping(other, true);
  noteTyping(other, false);
  expect(mayBeUnsaved(other)).toBe(false);
});

test("a window does not wait for ever to hear where its file is, nor twice", async () => {
  const win = new Window({ frame: { name: "nowhere" } });
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  const disk = Promise.withResolvers<string>();
  let looks = 0;
  const look = () => {
    looks++;
    return disk.promise;
  };
  expect(await pathInTime(win, look, 5)).toBeNull();
  expect(await pathInTime(win, look, 60_000)).toBeNull();
  expect(looks).toBe(1);
  disk.resolve("/Home/Plan.txt");
  await disk.promise;
  expect(await pathInTime(win, look, 60_000)).toBe("/Home/Plan.txt");
  warned.mockRestore();
});

test("a save that waits for the user's answer is unsaved, and no failure yet", () => {
  const win = new Window({ frame: { name: "asked" } });
  const undecided = Object.assign(new Error("whose?"), { code: "EUNDECIDED" });
  expect(noteFailedSave(win, undecided)).toBe(true);
  expect([hasFailedSave(win), awaitsAnswer(win)]).toEqual([true, true]);
  // It is told when it comes to a real one, once.
  expect(noteFailedSave(win, new Error("no room"))).toBe(true);
  expect([noteFailedSave(win, undecided), awaitsAnswer(win)]).toEqual([false, false]);
  expect([noteSave(win), hasFailedSave(win)]).toEqual([true, false]);
});

test("the window leaves its session before it shows another version", async () => {
  const { win, cfg, order } = sharedDocument("theirs");
  await endDocumentSharing(win);
  expect(order).toEqual([]);
  noteSaving(win, cfg);
  await endDocumentSharing(win);
  expect(order).toEqual(["left"]);
});

const undecided = () => Object.assign(new Error("whose?"), { code: "EUNDECIDED" });
const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => error,
  );

test("a last save says when the user was not asked again whose version stays", async () => {
  const win = new Window({ frame: { name: "open question" } });
  noteFailedSave(win, undecided());
  // The app cannot save now, and so asks nothing.
  const silent = await failureOf(lastSave(win, { save: () => undefined }));
  expect(isUnaskedSave(silent)).toBe(true);
  expect(awaitsAnswer(win)).toBe(true);
  // One that only reports the failure has asked.
  const asked = await failureOf(
    lastSave(win, {
      save: () => {
        noteFailedSave(win, undecided());
        return undefined;
      },
    }),
  );
  expect(isUnaskedSave(asked)).toBe(false);
});

test("a quit asks once whose version stays, and does not end the sharing for it", async () => {
  const { win, order } = sharedDocument("asked at the quit");
  let asks = 0;
  const failure = await failureOf(
    saveForQuit([win], {
      stopSharing: () => {
        order.push("left");
        return undefined;
      },
      save: () => {
        asks++;
        return Promise.reject(undecided());
      },
    }),
  );
  expect(failure).toMatchObject({ code: "EUNDECIDED" });
  expect([asks, order]).toEqual([1, []]);
});
