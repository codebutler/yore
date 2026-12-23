---
title: "The Stop button that installed everything"
date: 2026-12-23T16:30:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [linux, pacman, security, polkit, gnupg, packaging]
summary: >
  Software Update for Yore on Arch Linux: a window over pacman, a small service
  that runs as root, and a signed package repository. The window was the easy
  part. What took the time was Stop, who may answer, a desktop that does not
  start, and where the signing key may live.
---

The Software Update window has a Stop button. Press it while pacman downloads, and the
window says that nothing was changed. In the first version that was true in the test
container. In one set up the way a real computer is, pacman went on and installed
everything.

Yore runs as a desktop environment of its own on Arch Linux ARM now, so it needed a way
to be updated. The plan was modest. Arch has a package manager, so Yore does not get
another one. A tray icon says that updates wait. A window shows them. A service of a few
hundred lines, `yore-updates`, runs `pacman -Syu` as root once polkit has asked for a
password, and passes pacman's questions on to the window. It takes no package name, no
file and no option from its caller. It can do one other thing: put back the Yore before
this one.

![The Software Update window. pacman asks whether to proceed, and a line above the buttons names a package that was not in the list the user agreed to.](./assets/the-stop-button-that-installed-everything/window.png)

## Stop

The service stopped pacman as one stops anything, with a signal to its process. In the
container that worked every time.

pacman 7 downloads in a child process that runs as another user, in a sandbox. While the
child is at work the parent ignores the interrupt: in a terminal, Ctrl+C reaches both,
and it is the child that ends. We told only the parent, which was not listening. The
download went on to its end, and then so did the installation.

The container had hidden this because it was set up with `DisableSandbox`, the usual line
that makes pacman work in Docker. With it there is no child. The one setting that made the
test possible had removed the thing under test. It turned out that only half of the
sandbox fails in a container, and `DisableSandboxFilesystem` turns off just that half.
With this in place the old code installed everything, on demand, and a signal to the
whole process group stopped it.

## Who is asking

The next hole was one of manners. polkit asks for a password before an update begins, and
the service then answered whoever called. Any program of the same user could say yes to a
question it had not asked, or stop an update that somebody else had begun. Now the
connection that began the run is the only one that is heard. If its window was closed, the
next window has to be let in by polkit again.

There is a case with no window at all: an update brings a Yore that does not start. After
three faults in a row the session script, on the text screen, now offers the version
before, which was kept for this. It runs through the same service, with the password typed
in the terminal.

That way back opened a door of its own. The script puts the old version in place and
starts itself again, and its first act was to clear the marker that says the screen was
locked. So a locked desktop that failed came back open. A new environment variable would
have been the obvious fix, and a wrong one: the script that runs next is the *older* one,
and knows of no new variable. If the marker is there, the login ends, and the login screen
asks for the password. That works with every version of the script there ever was.

## Half a file

`yore-repository` is a tiny package with a key and one entry for `/etc/pacman.conf`. Its
install script emptied that file and wrote it again. On a full disk that leaves a computer
with no repositories at all. The new file is now written beside the old one, has to be one
that pacman itself can read, with every other repository still in it, and then takes the
old one's place in one step. The trial for this limited the size of files the shell could
write, and cut the script off in the middle.

## Where the key lives

Packages run scripts as root, and pacman trusts a key for every repository, not only the
one it came with. So whoever has the signing key has every computer that uses the
repository.

In the first workflow one job had both the signing key and the keys of the storage. A
review took it apart, and it became three jobs, each with one secret or none: one built,
one signed without a network, one uploaded. It was a careful piece of work, with a shell script that compared every line
of the database it was given with the one that was served. It was also beside the point.
All our runners share one Docker daemon, and pull requests run on them. A job that holds a
key next to a daemon that anybody's code can talk to does not hold it alone.

So the workflow has no secret now. It builds, and leaves the packages with a list of their
checksums. Signing is one command on the computer of whoever has the key:

```
Release 2, for https://yore.computer/packages/arch/aarch64
Served now: release 1 (yore.db 788f055da3b2db9b…)

yore-desktop 0.1.0.r1.gabc1231-1 -> 0.1.0.r2.gabc1232-1

Signed with 52783583AEAD92BAFCBD4C8966CF8DBC2BCDA69E
Every computer that has the repository will install this, as root.
To sign and publish it, type its number (2):
```

Most of the careful script went away with the jobs. It had to check a database that
somebody else had made. The signer makes its own, from packages it has looked at itself
and the last release it signed. For the packages of the trial the entries came out as
Arch's own `repo-add` writes them, byte for byte.

Looking at a package was the next thing to get wrong. The first signer had a small tar
reader of its own, 150 lines, well tested. The review asked one question: what if it reads
another package than pacman does? Tar is old and has many ways to say a thing twice, and
whoever can find one difference shows us one file and gives root another. No amount of
tests answers that. So the reader is gone, and `bsdtar` reads the packages: it is part of
macOS, and it is the library that pacman uses.

One line then replaced a page of rules about odd headers, sizes and trailing data. `bsdtar`
also *wrote* these packages, for makepkg. Have it read one and write it again:

```
bsdtar -cf - @package.tar | cmp - package.tar
```

If a single byte differs, something is in there that makepkg did not put there, and the
package is refused. An archive from a build comes out the same on a Mac, long names, links
and all.

One check is new. A signature says who signed something, not when. Whoever gets into the
bucket could put last month's database back, correctly signed, and the next release would
be built on it. So each database carries a number that counts up, in a comment that
pacman passes over (the place where `git archive` puts a commit), and the signer remembers
the last one it published. Anything else is refused until it is told in so many words that
this is right.

The computers themselves do not check that number. pacman has no notion of it, and an old
database that is signed is still a good one to them.

## What we would do again

- **Ask what the test setup turned off.** A line that makes a program work in a
  container may be the line that makes the test worthless.
- **Think of the version that is already out there.** What an old script does with a new
  one's state cannot be fixed later. State both of them read already is the safe signal.
- **Do not read a format your way when somebody else reads it for real.** The check has
  to see what the victim will see.
- **Move the trust before you check harder.** Three jobs that check each other were more
  code, and less safe, than one that is somewhere else.
- **Revoke a key for real.** We gave a throw-away key to a pretend thief, revoked it,
  and watched pacman refuse what he signed. We also saw that a computer which missed the
  update in between stops taking updates altogether. The taskbar says so now, instead of
  quietly finding nothing new.

Nothing is published yet. There is not even a key: making one is the part that no job does,
and that is rather the idea.
