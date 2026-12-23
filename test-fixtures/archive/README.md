Small zips for `sdk/lib/archive.test.ts`.

- `notes.zip`: one folder, `notes/a.txt` ("first note") and `notes/b.txt` ("second note").
- `several.zip`: the same folder and `plain.txt` ("plain") at the top.
- `locked.zip`: `notes/a.txt` and `plain.txt`, both encrypted; the password is `secret`.
- `partly-locked.zip`: `plain.txt` in the clear, then `notes/a.txt` encrypted with `secret`.
- `pictures.zip`: `dot.png` (one pixel), `x.svg`, `X.SVG`, `x.html` and `x.pdf`, the first
  three of those with a script in them, and `locked.png`, encrypted with `secret`.
- `climbing.zip`: `../../climbed.txt`, `ok/../sideways.txt`, `/absolute/a.txt` and `ok/b.txt`.

Made with Info-ZIP (`zip -X`, `-P secret`), but `climbing.zip` and the unlocked files of
`pictures.zip` with Python's `zipfile`, which stores names as given.
