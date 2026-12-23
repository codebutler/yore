Small zips for `sdk/lib/archive.test.ts`.

- `notes.zip`: one folder, `notes/a.txt` ("first note") and `notes/b.txt` ("second note").
- `several.zip`: the same folder and `plain.txt` ("plain") at the top.
- `locked.zip`: `notes/a.txt` and `plain.txt`, both encrypted; the password is `secret`.
- `partly-locked.zip`: `plain.txt` in the clear, then `notes/a.txt` encrypted with `secret`.
- `climbing.zip`: `../../climbed.txt`, `ok/../sideways.txt`, `/absolute/a.txt` and `ok/b.txt`.

The first four were made with Info-ZIP (`zip -X`, `-P secret`), the last with
Python's `zipfile`, which stores names as given.
